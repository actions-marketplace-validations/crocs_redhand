import { clearReport, invalidateTest, noteActivity, readReport, recordDecision, recordTest } from "./report.js";
import { isTestCommand, observeTest } from "./evidence.js";
import type { CheckResult } from "../types.js";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../config.js";
import { runCheck } from "../engine/runner.js";
import {
  captureFolderBaseline,
  captureGitSessionBaseline,
  clearSnapshots,
  detectGitRoot,
  hasSnapshots,
  markGitSessionMutated,
  readGitSessionBaseline,
  recordFileSnapshot,
} from "../engine/workspace.js";
import { formatAgentFeedback } from "../format.js";

export type HookPlatform = "auto" | "antigravity" | "claude" | "codex" | "cursor";

interface AntigravityPayload {
  conversationId?: string;
  workspacePaths?: string[];
  cwd?: string;
  hookEventName?: string;
  toolCall?: {
    id?: string;
    name?: string;
    args?: Record<string, unknown>;
  };
  executionNum?: number;
  terminationReason?: string;
  continuationActive?: boolean;
}

interface ClaudeOrCodexPayload {
  session_id?: string;
  turn_id?: string;
  cwd?: string;
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown> | string;
  stop_hook_active?: boolean;
  last_assistant_message?: string;
}

interface CursorPayload {
  hook_event_name?: string;
  version?: number;
  cursor_version?: string;
  conversation_id?: string;
  workspace_roots?: string[];
  cwd?: string;
  command?: string;
  file_path?: string;
  status?: string;
  loop_count?: number;
}

export interface HookOutcome {
  exitCode: number;
  stdout?: string;
  stderr?: string;
}

const MUTATING_TOOLS = new Set([
  "edit_file",
  "write_file",
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content",
  "edit",
  "write",
  "multiedit",
  "notebookedit",
  "apply_patch",
]);

const SHELL_TOOLS = new Set([
  "run_command",
  "bash",
  "shell",
  "terminal",
  "exec",
  "exec_command",
  "local_shell",
  "container.exec",
]);

const BYPASS_CMD_RE = /\bgit\s+[^\n]*--no-verify\b|\bHUSKY\s*=\s*0\b/;
const APPLY_PATCH_FILE_RE = /^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$/gm;

function detectPlatform(
  payload: Record<string, unknown>,
  hint: HookPlatform,
): "antigravity" | "claude" | "codex" | "cursor" {
  if (hint !== "auto") return hint;

  const ev = typeof payload.hook_event_name === "string" ? payload.hook_event_name : "";
  if (
    "cursor_version" in payload ||
    "workspace_roots" in payload ||
    ev === "beforeShellExecution" ||
    ev === "afterFileEdit" ||
    ev === "beforeFileEdit" ||
    ev === "sessionStart" ||
    ev === "stop"
  ) {
    return "cursor";
  }

  if ("hookEventName" in payload || "toolCall" in payload || "workspacePaths" in payload) {
    return "antigravity";
  }

  if ("turn_id" in payload || "last_assistant_message" in payload) {
    return "codex";
  }

  return "claude";
}

function extractCommandString(args: Record<string, unknown> | string | undefined): string {
  if (!args) return "";
  if (typeof args === "string") return args;
  for (const key of ["CommandLine", "command", "cmd", "script"]) {
    const val = args[key];
    if (typeof val === "string") return val;
    if (Array.isArray(val)) return val.filter((x) => typeof x === "string").join(" ");
  }
  return "";
}

function extractPatchTargets(raw: string): string[] {
  const paths: string[] = [];
  for (const match of raw.matchAll(APPLY_PATCH_FILE_RE)) {
    const p = match[1]?.trim();
    if (p) paths.push(p);
  }
  return paths;
}

function extractTargetPaths(args: Record<string, unknown> | string | undefined): string[] {
  if (!args) return [];
  if (typeof args === "string") {
    return extractPatchTargets(args);
  }

  const paths: string[] = [];
  for (const key of ["Path", "TargetFile", "path", "file_path", "filePath", "notebook_path"]) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) {
      paths.push(val);
    }
  }

  for (const key of ["patch", "input", "diff", "cmd", "command"]) {
    const val = args[key];
    if (typeof val === "string" && val.includes("*** ")) {
      paths.push(...extractPatchTargets(val));
    }
  }

  return paths;
}

function getBlockCounterPath(cwd: string, sessionId: string): string {
  const dir = process.env.PLUGIN_DATA
    ? path.join(process.env.PLUGIN_DATA, "hook-state")
    : path.join(os.tmpdir(), "redhand-hook-state");
  const canonical = fs.realpathSync.native(cwd);
  const hash = crypto
    .createHash("sha256")
    .update(`${process.platform === "win32" ? canonical.toLowerCase() : canonical}::${sessionId}`)
    .digest("hex")
    .slice(0, 16);
  return path.join(dir, `${hash}.json`);
}

function readBlockCount(cwd: string, sessionId: string): number {
  try {
    const raw = JSON.parse(fs.readFileSync(getBlockCounterPath(cwd, sessionId), "utf8")) as {
      count?: number;
      updatedAt?: number;
    };
    // Expire stale counts after 10 minutes.
    if (raw.updatedAt && Date.now() - raw.updatedAt > 10 * 60 * 1000) return 0;
    return typeof raw.count === "number" ? raw.count : 0;
  } catch {
    return 0;
  }
}

function writeBlockCount(cwd: string, sessionId: string, count: number): boolean {
  const p = getBlockCounterPath(cwd, sessionId);
  try {
    if (count <= 0) {
      fs.rmSync(p, { force: true });
      return true;
    }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify({ count, updatedAt: Date.now() }), { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

type Platform = Exclude<HookPlatform, "auto">;

function normalizeEvent(raw: Record<string, unknown>, platform: Platform) {
  const ag = raw as AntigravityPayload;
  const cursor = raw as CursorPayload;
  const cc = raw as ClaudeOrCodexPayload;
  const name = (ag.hookEventName || cc.hook_event_name || "").toLowerCase();
  const tool = (ag.toolCall?.name || cc.tool_name || "").toLowerCase();
  const args = ag.toolCall?.args ?? cc.tool_input;
  const shell = SHELL_TOOLS.has(tool) || name === "beforeshellexecution";
  const editing = MUTATING_TOOLS.has(tool) || name === "beforefileedit" || name === "afterfileedit";
  return {
    name, platform, shell, editing,
    active: cc.stop_hook_active === true || ag.continuationActive === true || (cursor.loop_count ?? 0) > 0,
    output: raw.tool_response ?? raw.error,
    cwd: cc.cwd || ag.workspacePaths?.[0] || cursor.workspace_roots?.[0] || process.cwd(),
    session: ag.conversationId || cc.session_id || cursor.conversation_id || "default",
    command: cursor.command ?? extractCommandString(args),
    paths: cursor.file_path ? [cursor.file_path] : extractTargetPaths(args),
    canceled: (ag.terminationReason && ag.terminationReason !== "NO_TOOL_CALL") ||
      (cursor.status && cursor.status !== "completed"),
    loops: ag.executionNum ?? cursor.loop_count ?? 0,
  };
}

type Event = ReturnType<typeof normalizeEvent>;

function respond(event: Event, message?: string): HookOutcome {
  const { platform, name } = event;
  if (platform === "antigravity") {
    const decision = message ? (name === "stop" ? "continue" : "deny") : "allow";
    const response = name === "sessionstart" ? {} : { decision, reason: message };
    return { exitCode: 0, stdout: JSON.stringify(response) };
  }
  if (platform === "cursor") {
    const response = name === "beforeshellexecution"
      ? { permission: message ? "deny" : "allow", user_message: message, agent_message: message }
      : { followup_message: message };
    return { exitCode: 0, stdout: JSON.stringify(response) };
  }
  return message ? { exitCode: 2, stderr: message } : { exitCode: 0 };
}

function issueSignature(result: CheckResult) {
  // Stable across line shifts, different for a changed condition or new violation.
  const blocking = result.errors ? result.findings.filter(f => f.severity === "error") : result.findings;
  const facts = blocking.map(f => JSON.stringify([f.file, f.rule, f.message, f.snippet?.trim()])).sort();
  return crypto.createHash("sha256").update(JSON.stringify(facts)).digest("hex");
}

function handoff(event: Event, reason: string): HookOutcome {
  const systemMessage = `Redhand: ${reason} Review the unresolved result with redhand report.`;
  if (event.platform === "claude" || event.platform === "codex") {
    return { exitCode: 0, stdout: JSON.stringify({ systemMessage }) };
  }
  return respond(event);
}

async function handleEvent(event: Event, observe: boolean): Promise<HookOutcome> {
  const { cwd, platform, session, name } = event;
  const post = name === "posttooluse" || name === "posttoolusefailure";
  if (post && (!event.shell || !isTestCommand(event.command))) return respond(event);

  const gitRoot = detectGitRoot(cwd);
  const root = gitRoot ?? cwd;
  const config = loadConfig(root);
  noteActivity(root, platform, name);
  if (post) {
    try {
      const last = readReport(root, session);
      const open = last && ["blocked", "running", "failed"].includes(last.decision);
      const item = observeTest(root, cwd, event.command, event.output, name === "posttoolusefailure",
        open ? last.firstFailure : undefined);
      if (item) recordTest(root, session, platform, item);
    } catch { /* A malformed test event cannot block tool execution. */ }
    return respond(event);
  }
  if (name === "interrupt" || (name === "stop" && event.canceled)) {
    recordDecision(root, session, platform, "cancelled", readBlockCount(root, session));
    writeBlockCount(root, session, 0);
    return respond(event);
  }
  const reset = () => {
    if (gitRoot) captureGitSessionBaseline(root, config, session, false);
    else if (platform === "cursor") captureFolderBaseline(root, config, session);
    else clearSnapshots(root, session);
    writeBlockCount(root, session, 0);
  };

  if (name === "sessionstart") {
    clearReport(root, session);
    reset();
    return respond(event);
  }

  if (name !== "stop") {
    if (event.shell && BYPASS_CMD_RE.test(event.command)) {
      recordDecision(root, session, platform, observe ? "observed" : "blocked", 0, undefined, true);
      if (!observe) return respond(event, "Redhand blocked git hook bypass (--no-verify / HUSKY=0). Fix the failing check instead.");
    }
    if (event.editing || event.shell) {
      invalidateTest(root, session, platform);
      if (gitRoot) {
        markGitSessionMutated(root, config, session);
      } else if (event.shell) {
        captureFolderBaseline(root, config, session, true);
      } else if (event.editing && name !== "afterfileedit") {
        for (const target of event.paths) recordFileSnapshot(root, target, config, session);
      }
    }
    return respond(event);
  }

  const last = readReport(root, session);
  const retry = event.active && last?.platform === platform && last.decision === "blocked" &&
    Date.now() - Date.parse(last.at) < 600_000;
  const blocks = Math.max(readBlockCount(root, session), retry ? last.blocks : 0);
  const baseline = gitRoot ? readGitSessionBaseline(root, session) : null;
  const maxBlocks = baseline?.config?.maxStopBlocks ?? config.maxStopBlocks;
  const capped = blocks >= maxBlocks || event.loops >= maxBlocks;
  if (gitRoot) {
    if (baseline && !baseline.mutated) return respond(event);
  } else if (!hasSnapshots(root, session)) {
    if (blocks || last?.decision === "running") recordDecision(root, session, platform, "incomplete", blocks);
    return respond(event);
  }

  try {
    const result = await runCheck({
      cwd: root, mode: gitRoot ? "git" : "snapshot", sessionId: session,
      gitSessionScoped: Boolean(baseline), agentMode: true,
    });
    const signature = result.passed ? undefined : issueSignature(result);
    const stalled = retry && last.signature === signature && Boolean(signature);
    const decision = result.passed ? (result.skipped?.length ? "incomplete" : result.filesChecked ? "passed" : "unchanged")
      : observe ? "observed" : capped ? "limit" : stalled ? "stalled" : "blocked";
    const recorded = recordDecision(root, session, platform, decision, blocks, result, false, signature);
    if (decision === "blocked") {
      const counted = writeBlockCount(root, session, blocks + 1);
      if (!counted && !recorded) return handoff(event, "Retry state unavailable.");
      return respond(event, formatAgentFeedback(result));
    }
    reset();
    if (decision === "limit") return handoff(event, "Retry limit reached.");
    if (decision === "stalled") return handoff(event, "Same findings after a retry.");
    if (decision === "incomplete" && !observe) return handoff(event, "Some files could not be checked.");
    return respond(event);
  } catch (err) {
    recordDecision(root, session, platform, "failed", blocks);
    const counted = writeBlockCount(root, session, observe || capped ? 0 : blocks + 1);
    if (!observe && (capped || !counted)) return handoff(event, "Static check failed.");
    return respond(event, observe ? undefined : `Redhand could not check this turn: ${(err as Error).message}`);
  }
}

export async function processHookInput(
  rawStdin: string,
  platformHint: HookPlatform = "auto",
  observe = false,
): Promise<HookOutcome> {
  const trimmed = rawStdin.trim();
  if (!trimmed) {
    if (platformHint === "antigravity") return { exitCode: 0, stdout: '{"decision":"allow"}' };
    if (platformHint === "cursor") return { exitCode: 0, stdout: "{}" };
    return { exitCode: 0 };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    if (platformHint === "antigravity") return { exitCode: 0, stdout: '{"decision":"allow"}' };
    if (platformHint === "cursor") return { exitCode: 0, stdout: "{}" };
    return { exitCode: 0 };
  }

  const platform = detectPlatform(parsed, platformHint);
  const event = normalizeEvent(parsed, platform);
  if (!observe) return handleEvent(event, false);
  try {
    return await handleEvent(event, true);
  } catch {
    recordDecision(event.cwd, event.session, platform, "failed", 0);
    return respond(event);
  }
}

export async function runHookFromStdin(platformHint: HookPlatform = "auto", observe = false): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  const outcome = await processHookInput(raw, platformHint, observe);
  if (outcome.stdout) {
    process.stdout.write(`${outcome.stdout}\n`);
  }
  if (outcome.stderr) {
    process.stderr.write(`${outcome.stderr}\n`);
  }
  process.exitCode = outcome.exitCode;
}
