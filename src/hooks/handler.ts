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
  const hash = crypto
    .createHash("sha256")
    .update(`${path.resolve(cwd).toLowerCase()}::${sessionId}`)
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

function writeBlockCount(cwd: string, sessionId: string, count: number): void {
  const p = getBlockCounterPath(cwd, sessionId);
  try {
    if (count <= 0) {
      fs.rmSync(p, { force: true });
      return;
    }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify({ count, updatedAt: Date.now() }), "utf8");
  } catch {
    return;
  }
}

async function handleAntigravity(payload: AntigravityPayload): Promise<HookOutcome> {
  const cwd = payload.cwd || payload.workspacePaths?.[0] || process.cwd();
  const sessionId = payload.conversationId || "default";
  const event = payload.hookEventName || "";
  const config = loadConfig(cwd);

  if (event === "SessionStart") {
    const gitRoot = detectGitRoot(cwd);
    if (gitRoot) {
      captureGitSessionBaseline(gitRoot, loadConfig(gitRoot), sessionId, false);
    }
    return { exitCode: 0, stdout: "{}" };
  }

  if (event === "PreToolUse") {
    const toolName = (payload.toolCall?.name || "").toLowerCase();
    const args = payload.toolCall?.args;

    if (SHELL_TOOLS.has(toolName)) {
      const cmd = extractCommandString(args);
      if (BYPASS_CMD_RE.test(cmd)) {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            decision: "deny",
            reason:
              "Redhand blocked git hook bypass (--no-verify / HUSKY=0). Fix the failing check instead.",
          }),
        };
      }
    }

    const gitRoot = detectGitRoot(cwd);
    if (gitRoot && (MUTATING_TOOLS.has(toolName) || SHELL_TOOLS.has(toolName))) {
      markGitSessionMutated(gitRoot, loadConfig(gitRoot), sessionId);
    } else if (!gitRoot && MUTATING_TOOLS.has(toolName)) {
      for (const filePath of extractTargetPaths(args)) {
        recordFileSnapshot(cwd, filePath, config, sessionId);
      }
    }

    return { exitCode: 0, stdout: JSON.stringify({ decision: "allow" }) };
  }

  if (event === "Stop") {
    if (payload.terminationReason && payload.terminationReason !== "NO_TOOL_CALL") {
      return { exitCode: 0, stdout: JSON.stringify({ decision: "allow" }) };
    }

    const blocksSoFar = readBlockCount(cwd, sessionId);
    if (
      (typeof payload.executionNum === "number" && payload.executionNum >= config.maxStopBlocks) ||
      blocksSoFar >= config.maxStopBlocks
    ) {
      writeBlockCount(cwd, sessionId, 0);
      return { exitCode: 0, stdout: JSON.stringify({ decision: "allow" }) };
    }

    const gitRoot = detectGitRoot(cwd);
    if (gitRoot) {
      const baseline = readGitSessionBaseline(gitRoot, sessionId);
      if (baseline && !baseline.mutated) {
        return { exitCode: 0, stdout: JSON.stringify({ decision: "allow" }) };
      }
    } else if (!hasSnapshots(cwd, sessionId)) {
      // No Git repo and no files edited during this session; do not block Q&A turns.
      return { exitCode: 0, stdout: JSON.stringify({ decision: "allow" }) };
    }

    const result = await runCheck({
      cwd,
      mode: gitRoot ? "git" : "snapshot",
      sessionId,
      gitSessionScoped: Boolean(gitRoot),
      agentMode: true,
    });

    if (result.filesChecked === 0 || result.passed) {
      writeBlockCount(cwd, sessionId, 0);
      if (gitRoot) {
        captureGitSessionBaseline(gitRoot, loadConfig(gitRoot), sessionId, false);
      } else if (result.filesChecked > 0) {
        clearSnapshots(cwd, sessionId);
      }
      return { exitCode: 0, stdout: JSON.stringify({ decision: "allow" }) };
    }

    writeBlockCount(cwd, sessionId, blocksSoFar + 1);
    return {
      exitCode: 0,
      stdout: JSON.stringify({
        decision: "continue",
        reason: formatAgentFeedback(result),
      }),
    };
  }

  return { exitCode: 0, stdout: "{}" };
}

async function handleClaudeOrCodex(payload: ClaudeOrCodexPayload): Promise<HookOutcome> {
  const cwd = payload.cwd || process.cwd();
  const sessionId = payload.session_id || "default";
  const event = payload.hook_event_name || "";
  const config = loadConfig(cwd);

  if (event === "SessionStart") {
    const gitRoot = detectGitRoot(cwd);
    if (gitRoot) {
      captureGitSessionBaseline(gitRoot, loadConfig(gitRoot), sessionId, false);
    }
    return { exitCode: 0 };
  }

  if (event === "PreToolUse") {
    const toolName = (payload.tool_name || "").toLowerCase();
    const args = payload.tool_input;

    if (SHELL_TOOLS.has(toolName)) {
      const cmd = extractCommandString(args);
      if (BYPASS_CMD_RE.test(cmd)) {
        return {
          exitCode: 2,
          stderr:
            "Redhand blocked git hook bypass (--no-verify / HUSKY=0). Fix the failing check instead.",
        };
      }
    }

    const gitRoot = detectGitRoot(cwd);
    if (gitRoot && (MUTATING_TOOLS.has(toolName) || SHELL_TOOLS.has(toolName))) {
      markGitSessionMutated(gitRoot, loadConfig(gitRoot), sessionId);
    } else if (!gitRoot && MUTATING_TOOLS.has(toolName)) {
      for (const filePath of extractTargetPaths(args)) {
        recordFileSnapshot(cwd, filePath, config, sessionId);
      }
    }

    return { exitCode: 0 };
  }

  if (event === "Stop") {
    const blocksSoFar = readBlockCount(cwd, sessionId);
    if (
      (payload.stop_hook_active && blocksSoFar >= config.maxStopBlocks) ||
      blocksSoFar >= config.maxStopBlocks
    ) {
      writeBlockCount(cwd, sessionId, 0);
      return { exitCode: 0 };
    }

    const gitRoot = detectGitRoot(cwd);
    if (gitRoot) {
      const baseline = readGitSessionBaseline(gitRoot, sessionId);
      if (baseline && !baseline.mutated) {
        return { exitCode: 0 };
      }
    } else if (!hasSnapshots(cwd, sessionId)) {
      return { exitCode: 0 };
    }

    const result = await runCheck({
      cwd,
      mode: gitRoot ? "git" : "snapshot",
      sessionId,
      gitSessionScoped: Boolean(gitRoot),
      agentMode: true,
    });

    if (result.filesChecked === 0 || result.passed) {
      writeBlockCount(cwd, sessionId, 0);
      if (gitRoot) {
        captureGitSessionBaseline(gitRoot, loadConfig(gitRoot), sessionId, false);
      } else if (result.filesChecked > 0) {
        clearSnapshots(cwd, sessionId);
      }
      return { exitCode: 0 };
    }

    writeBlockCount(cwd, sessionId, blocksSoFar + 1);
    return {
      exitCode: 2,
      stderr: formatAgentFeedback(result),
    };
  }

  return { exitCode: 0 };
}

async function handleCursor(payload: CursorPayload): Promise<HookOutcome> {
  const cwd = payload.cwd || payload.workspace_roots?.[0] || process.cwd();
  const sessionId = payload.conversation_id || "default";
  const event = (payload.hook_event_name || "").toLowerCase();
  const config = loadConfig(cwd);

  if (event === "sessionstart") {
    const gitRoot = detectGitRoot(cwd);
    if (gitRoot) {
      captureGitSessionBaseline(gitRoot, loadConfig(gitRoot), sessionId, false);
    } else {
      captureFolderBaseline(cwd, config, sessionId);
    }
    return { exitCode: 0, stdout: "{}" };
  }

  if (event === "beforeshellexecution") {
    const cmd =
      typeof payload.command === "string"
        ? payload.command
        : extractCommandString(payload as unknown as Record<string, unknown>);
    if (BYPASS_CMD_RE.test(cmd)) {
      const msg =
        "Redhand blocked git hook bypass (--no-verify / HUSKY=0). Fix the failing check instead.";
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          permission: "deny",
          user_message: msg,
          agent_message: msg,
        }),
      };
    }

    const gitRoot = detectGitRoot(cwd);
    if (gitRoot) {
      markGitSessionMutated(gitRoot, loadConfig(gitRoot), sessionId);
    } else if (!hasSnapshots(cwd, sessionId)) {
      captureFolderBaseline(cwd, config, sessionId);
    }

    return { exitCode: 0, stdout: JSON.stringify({ permission: "allow" }) };
  }

  if (event === "beforefileedit" || event === "afterfileedit") {
    const gitRoot = detectGitRoot(cwd);
    if (gitRoot) {
      markGitSessionMutated(gitRoot, loadConfig(gitRoot), sessionId);
    } else if (event === "beforefileedit" && payload.file_path) {
      recordFileSnapshot(cwd, payload.file_path, config, sessionId);
    }
    return { exitCode: 0, stdout: "{}" };
  }

  if (event === "stop") {
    if (payload.status && payload.status !== "completed") {
      return { exitCode: 0, stdout: "{}" };
    }

    const blocksSoFar = readBlockCount(cwd, sessionId);
    if (
      (typeof payload.loop_count === "number" && payload.loop_count >= config.maxStopBlocks) ||
      blocksSoFar >= config.maxStopBlocks
    ) {
      writeBlockCount(cwd, sessionId, 0);
      return { exitCode: 0, stdout: "{}" };
    }

    const gitRoot = detectGitRoot(cwd);
    if (gitRoot) {
      const baseline = readGitSessionBaseline(gitRoot, sessionId);
      if (baseline && !baseline.mutated) {
        return { exitCode: 0, stdout: "{}" };
      }
    } else if (!hasSnapshots(cwd, sessionId)) {
      return { exitCode: 0, stdout: "{}" };
    }

    const result = await runCheck({
      cwd,
      mode: gitRoot ? "git" : "snapshot",
      sessionId,
      gitSessionScoped: Boolean(gitRoot),
      agentMode: true,
    });

    if (result.filesChecked === 0 || result.passed) {
      writeBlockCount(cwd, sessionId, 0);
      if (gitRoot) {
        captureGitSessionBaseline(gitRoot, loadConfig(gitRoot), sessionId, false);
      } else if (result.filesChecked > 0) {
        captureFolderBaseline(cwd, config, sessionId);
      }
      return { exitCode: 0, stdout: "{}" };
    }

    writeBlockCount(cwd, sessionId, blocksSoFar + 1);
    return {
      exitCode: 0,
      stdout: JSON.stringify({
        followup_message: formatAgentFeedback(result),
      }),
    };
  }

  return { exitCode: 0, stdout: "{}" };
}

export async function processHookInput(
  rawStdin: string,
  platformHint: HookPlatform = "auto",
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
  if (platform === "antigravity") {
    return handleAntigravity(parsed as unknown as AntigravityPayload);
  }
  if (platform === "cursor") {
    return handleCursor(parsed as unknown as CursorPayload);
  }
  return handleClaudeOrCodex(parsed as unknown as ClaudeOrCodexPayload);
}

export async function runHookFromStdin(platformHint: HookPlatform = "auto"): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  const outcome = await processHookInput(raw, platformHint);
  if (outcome.stdout) {
    process.stdout.write(`${outcome.stdout}\n`);
  }
  if (outcome.stderr) {
    process.stderr.write(`${outcome.stderr}\n`);
  }
  process.exitCode = outcome.exitCode;
}
