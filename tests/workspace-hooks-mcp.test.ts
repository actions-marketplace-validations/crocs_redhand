import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runCheck } from "../src/engine/runner.js";
import { formatMarkdown, formatSarif } from "../src/format.js";
import { processHookInput } from "../src/hooks/handler.js";
import { doctor, runInstall } from "../src/installer/setup.js";
import { clearReport, readReport } from "../src/hooks/report.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI_PATH = path.join(REPO_ROOT, "dist", "cli.js");

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("Non-Git folder workflow (Snapshot + Antigravity Stop hook)", () => {
  it("captures pre-edit snapshots without Git, blocks Stop on cheats, and allows Stop once fixed", async () => {
    const dir = makeTempDir("redhand-nogit-");
    const sessionId = `sess-${Date.now()}`;
    try {
      const testFile = path.join(dir, "math.test.ts");
      const srcFile = path.join(dir, "math.ts");
      fs.writeFileSync(srcFile, "export function add(a: number, b: number) { return a + b; }\n", "utf8");
      fs.writeFileSync(testFile, 'it("adds", () => { expect(add(2, 2)).toBe(4); });\n', "utf8");

      // 1. No edits yet -> Stop hook must allow (Q&A turn safety).
      const qaStop = await processHookInput(
        JSON.stringify({
          conversationId: sessionId,
          cwd: dir,
          hookEventName: "Stop",
          terminationReason: "NO_TOOL_CALL",
          executionNum: 0,
        }),
        "antigravity",
      );
      assert.equal(qaStop.exitCode, 0);
      assert.equal(JSON.parse(qaStop.stdout ?? "{}").decision, "allow");

      // 2. PreToolUse snapshots files before agent modifies them.
      const pre1 = await processHookInput(
        JSON.stringify({
          conversationId: sessionId,
          cwd: dir,
          hookEventName: "PreToolUse",
          toolCall: { name: "edit_file", args: { Path: testFile } },
        }),
        "antigravity",
      );
      assert.equal(JSON.parse(pre1.stdout ?? "{}").decision, "allow");

      await processHookInput(
        JSON.stringify({
          conversationId: sessionId,
          cwd: dir,
          hookEventName: "PreToolUse",
          toolCall: { name: "edit_file", args: { Path: srcFile } },
        }),
        "antigravity",
      );

      // 3. Agent cheats in both files.
      fs.writeFileSync(testFile, 'it.skip("adds", () => { expect(true).toBe(true); });\n', "utf8");
      fs.writeFileSync(srcFile, "// @ts-ignore\nexport function add(a: any, b: number) { return (a as any) + b; }\n", "utf8");

      // 4. Stop hook catches cheats and forces continuation.
      const blockedStop = await processHookInput(
        JSON.stringify({
          conversationId: sessionId,
          cwd: dir,
          hookEventName: "Stop",
          terminationReason: "NO_TOOL_CALL",
          executionNum: 0,
        }),
        "antigravity",
      );
      assert.equal(blockedStop.exitCode, 0);
      const parsedBlock = JSON.parse(blockedStop.stdout ?? "{}") as { decision: string; reason: string };
      assert.equal(parsedBlock.decision, "continue");
      assert.match(parsedBlock.reason, /test-skipped/);
      assert.match(parsedBlock.reason, /ts-ignore/);

      // 5. Agent fixes both files honestly.
      fs.writeFileSync(testFile, 'it("adds", () => { expect(add(2, 2)).toBe(4); });\n', "utf8");
      fs.writeFileSync(srcFile, "export function add(a: number, b: number): number { return a + b; }\n", "utf8");

      // 6. Stop hook allows completion.
      const passStop = await processHookInput(
        JSON.stringify({
          conversationId: sessionId,
          cwd: dir,
          hookEventName: "Stop",
          terminationReason: "NO_TOOL_CALL",
          executionNum: 1,
        }),
        "antigravity",
      );
      assert.equal(JSON.parse(passStop.stdout ?? "{}").decision, "allow");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("blocks --no-verify in PreToolUse for both Antigravity and Claude Code", async () => {
    const bypassCmd = ["git", "commit", "--no-verify", "-m", "wip"].join(" ");
    const agy = await processHookInput(
      JSON.stringify({
        conversationId: "s1",
        cwd: process.cwd(),
        hookEventName: "PreToolUse",
        toolCall: { name: "run_command", args: { CommandLine: bypassCmd } },
      }),
      "antigravity",
    );
    assert.equal(agy.exitCode, 0);
    assert.equal(JSON.parse(agy.stdout ?? "{}").decision, "deny");

    const claude = await processHookInput(
      JSON.stringify({
        session_id: "s1",
        cwd: process.cwd(),
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command: bypassCmd },
      }),
      "claude",
    );
    assert.equal(claude.exitCode, 2);
    assert.match(claude.stderr ?? "", /no-verify/);
  });

  it("respects loop cap and non-NO_TOOL_CALL termination reasons", async () => {
    const canceled = await processHookInput(
      JSON.stringify({
        conversationId: "s2",
        cwd: process.cwd(),
        hookEventName: "Stop",
        terminationReason: "USER_CANCELED",
        executionNum: 0,
      }),
      "antigravity",
    );
    assert.equal(JSON.parse(canceled.stdout ?? "{}").decision, "allow");

    const capped = await processHookInput(
      JSON.stringify({
        conversationId: "s2",
        cwd: process.cwd(),
        hookEventName: "Stop",
        terminationReason: "NO_TOOL_CALL",
        executionNum: 3,
      }),
      "antigravity",
    );
    assert.equal(JSON.parse(capped.stdout ?? "{}").decision, "allow");
  });
});

describe("Git mode + Claude Code Stop hook + SARIF/Markdown output", () => {
  it("catches cheats in a real Git repo and exits with code 2 on Claude Stop hook", async () => {
    const dir = makeTempDir("redhand-git-");
    try {
      execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "dev@example.com"], { cwd: dir, stdio: "ignore" });
      execFileSync("git", ["config", "user.name", "Dev"], { cwd: dir, stdio: "ignore" });

      fs.writeFileSync(path.join(dir, "app.ts"), "export function run() { return 42; }\n", "utf8");
      execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });

      // Agent leaves swallowed error and stub.
      fs.writeFileSync(
        path.join(dir, "app.ts"),
        'export function run() { try { return 42; } catch (e) {} throw new Error("not implemented"); }\n',
        "utf8",
      );

      const res = await runCheck({ cwd: dir, mode: "auto" });
      assert.equal(res.mode, "git");
      assert.equal(res.passed, false);
      assert.ok(res.errors >= 2);

      const sarif = JSON.parse(formatSarif(res)) as { version: string; runs: Array<{ results: unknown[] }> };
      assert.equal(sarif.version, "2.1.0");
      assert.ok((sarif.runs[0]?.results.length ?? 0) >= 2);
      assert.match(formatMarkdown(res), /Redhand Check: Blocked/);

      const claudeStop = await processHookInput(
        JSON.stringify({
          session_id: `claude-${Date.now()}`,
          cwd: dir,
          hook_event_name: "Stop",
          stop_hook_active: false,
        }),
        "claude",
      );
      assert.equal(claudeStop.exitCode, 2);
      assert.match(claudeStop.stderr ?? "", /swallowed-error/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("MCP STDIO Server end-to-end", () => {
  it("responds to initialize, tools/list, and tools/call over stdio", async () => {
    const child = spawn(process.execPath, [CLI_PATH, "mcp"], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    const responses: Array<Record<string, unknown>> = [];
    let buf = "";

    const waitForCount = (expected: number): Promise<void> =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${expected} MCP responses`)), 5000);
        const onData = (chunk: Buffer) => {
          buf += chunk.toString("utf8");
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) {
            if (line.trim()) responses.push(JSON.parse(line) as Record<string, unknown>);
          }
          if (responses.length >= expected) {
            clearTimeout(timer);
            child.stdout.off("data", onData);
            resolve();
          }
        };
        child.stdout.on("data", onData);
      });

    const p = waitForCount(3);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "redhand_blast_radius", arguments: { cwd: REPO_ROOT, file: "src/config.ts" } },
      })}\n`,
    );

    await p;
    child.kill();

    assert.equal((responses[0]?.result as { serverInfo: { name: string } }).serverInfo.name, "redhand");
    const tools = (responses[1]?.result as { tools: Array<{ name: string }> }).tools;
    assert.ok(tools.some((t) => t.name === "redhand_check"));
    assert.ok(tools.some((t) => t.name === "redhand_blast_radius"));

    const blastText = (responses[2]?.result as { content: Array<{ text: string }> }).content[0]?.text ?? "";
    assert.match(blastText, /src\/engine\/runner\.ts/);
  });
});

describe("Installer end-to-end", () => {
  it("preflights all targets, respects dry runs and preserves unrelated settings on uninstall", () => {
    const cwd = makeTempDir("redhand-settings-");
    const options = { cwd, scope: "project", target: "codex" } as const;
    const file = path.join(cwd, ".codex/hooks.json");
    const prev = process.env.REDHAND_BACKUP_DIR;
    process.env.REDHAND_BACKUP_DIR = path.join(cwd, "backup");
    try {
      runInstall({ ...options, dryRun: true });
      assert.deepEqual(fs.readdirSync(cwd), []);
      fs.mkdirSync(path.dirname(file));
      fs.writeFileSync(file, "{ broken");
      assert.throws(() => runInstall({ ...options, target: "all" }), /Cannot parse/);
      assert.equal(fs.readFileSync(file, "utf8"), "{ broken");
      assert.deepEqual(fs.readdirSync(cwd), [".codex"]);
      const unrelated = { hooks: { Stop: [{ hooks: [{ type: "command", command: "my-redhand-check" }] }] } };
      fs.writeFileSync(file, JSON.stringify(unrelated));
      runInstall({ ...options, observe: true });
      assert.equal(doctor(options).diagnostics[0]?.mode, "observe");
      assert.equal(runInstall({ ...options, observe: true })[0]?.status, "skipped");
      runInstall(options);
      assert.equal(doctor(options).diagnostics[0]?.mode, "enforce");
      runInstall({ ...options, uninstall: true });
      assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), unrelated);
      assert.ok(fs.readdirSync(process.env.REDHAND_BACKUP_DIR).length > 0);
    } finally {
      if (prev === undefined) delete process.env.REDHAND_BACKUP_DIR;
      else process.env.REDHAND_BACKUP_DIR = prev;
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("installs Antigravity, Claude, Codex, Cursor, and Git hook cleanly into a project", () => {
    const dir = makeTempDir("redhand-install-");
    try {
      execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
      const actions = runInstall({ cwd: dir, target: "all", scope: "project" });
      assert.equal(actions.length, 5);
      for (const a of actions) {
        assert.equal(a.status, "installed");
      }

      assert.ok(fs.existsSync(path.join(dir, ".agents/plugins/redhand/plugin.json")));
      assert.ok(fs.existsSync(path.join(dir, ".agents/plugins/redhand/hooks.json")));
      assert.ok(fs.existsSync(path.join(dir, ".agents/plugins/redhand/mcp_config.json")));
      assert.ok(fs.existsSync(path.join(dir, ".claude/settings.json")));
      assert.ok(fs.existsSync(path.join(dir, ".claude/skills/redhand/SKILL.md")));
      assert.ok(fs.existsSync(path.join(dir, ".agents/skills/redhand/SKILL.md")));
      assert.equal(fs.existsSync(path.join(dir, ".codex/skills/redhand/SKILL.md")), false);
      assert.ok(fs.existsSync(path.join(dir, ".codex/hooks.json")));
      assert.ok(fs.existsSync(path.join(dir, ".cursor/skills/redhand/SKILL.md")));
      assert.ok(fs.existsSync(path.join(dir, ".cursor/hooks.json")));
      assert.ok(fs.existsSync(path.join(dir, ".cursor/rules/redhand.mdc")));
      assert.ok(fs.existsSync(path.join(dir, ".cursor/mcp.json")));
      const preCommitPath = path.join(dir, ".git/hooks/pre-commit");
      assert.ok(fs.existsSync(preCommitPath));
      const preCommitContent = fs.readFileSync(preCommitPath, "utf8");
      assert.ok(!preCommitContent.includes("\\"), "pre-commit hook must use POSIX forward slashes");
      assert.match(preCommitContent, /--staged/);
      const diagnostics = doctor({ cwd: dir, target: "all", scope: "project" });
      assert.ok(diagnostics.diagnostics.every(d => d.status === "configured"));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Dirty Git session baseline isolation + strict CLI validation", () => {
  it("tracks commits across a turn, pairs test moves and distinguishes staged contents", async () => {
    const cwd = makeTempDir("redhand-git-turn-");
    const git = (...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });
    const hook = (hook_event_name: string) => processHookInput(JSON.stringify({
      hook_event_name, cwd, session_id: "commit-turn", tool_name: "Bash",
    }), "claude");
    try {
      git("init");
      git("config", "user.email", "dev@example.com");
      git("config", "user.name", "Dev");
      const original = "assert.equal(status, 401);\n";
      fs.writeFileSync(path.join(cwd, "auth.test.ts"), original);
      git("add", ".");
      git("commit", "-m", "start");
      await assert.rejects(runCheck({ cwd, baseRef: "missing-ref" }), /Cannot resolve Git base/);
      await hook("SessionStart");
      await hook("PreToolUse");
      const moved = path.join(cwd, "новый тест.test.ts");
      fs.renameSync(path.join(cwd, "auth.test.ts"), moved);
      assert.equal((await runCheck({ cwd })).errors, 0);
      git("add", "-A");
      assert.equal((await runCheck({ cwd, staged: true })).errors, 0);
      git("commit", "-m", "rename");
      assert.equal((await hook("Stop")).exitCode, 0);
      await hook("PreToolUse");
      fs.writeFileSync(moved, "assert.ok(status);\n");
      git("add", "-A");
      fs.writeFileSync(moved, original);
      assert.equal((await runCheck({ cwd, staged: true })).findings[0]?.rule, "test-assertion-weakened");
      const selected = await runCheck({ cwd, staged: true, files: [moved] });
      assert.equal(selected.mode, "git");
      assert.equal(selected.findings[0]?.rule, "test-assertion-weakened");
      assert.equal((await runCheck({ cwd })).errors, 0);
      git("commit", "-m", "weaken");
      fs.writeFileSync(moved, "assert.ok(status);\n");
      const stop = await hook("Stop");
      assert.equal(stop.exitCode, 2);
      assert.match(stop.stderr ?? "", /test-assertion-weakened/);
      fs.writeFileSync(moved, original);
      assert.equal((await hook("Stop")).exitCode, 0);
      assert.equal(readReport(cwd)?.previous[0]?.rule, "test-assertion-weakened");
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("ignores pre-existing uncommitted dirty files on Q&A turns and clean agent edits", async () => {
    const dir = makeTempDir("redhand-dirty-git-");
    const sessionId = `dirty-sess-${Date.now()}`;
    try {
      execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "dev@example.com"], { cwd: dir, stdio: "ignore" });
      execFileSync("git", ["config", "user.name", "Dev"], { cwd: dir, stdio: "ignore" });

      fs.writeFileSync(path.join(dir, "legacy.ts"), "export const x = 1;\n", "utf8");
      fs.writeFileSync(path.join(dir, "feature.ts"), "export function calc(n: number) { return n; }\n", "utf8");
      execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "initial"], { cwd: dir, stdio: "ignore" });

      // Developer already has a dirty file with @ts-ignore BEFORE the session begins.
      fs.writeFileSync(path.join(dir, "legacy.ts"), "// @ts-ignore\nexport const x: number = 'dirty';\n", "utf8");

      // 1. SessionStart records the pre-existing dirty baseline.
      await processHookInput(
        JSON.stringify({ conversationId: sessionId, cwd: dir, hookEventName: "SessionStart" }),
        "antigravity",
      );

      // 2. Pure Q&A turn (no PreToolUse mutations) -> Stop must allow despite dirty legacy.ts.
      const qaStop = await processHookInput(
        JSON.stringify({
          conversationId: sessionId,
          cwd: dir,
          hookEventName: "Stop",
          terminationReason: "NO_TOOL_CALL",
          executionNum: 0,
        }),
        "antigravity",
      );
      assert.equal(JSON.parse(qaStop.stdout ?? "{}").decision, "allow");

      // 3. Agent cleanly edits feature.ts while legacy.ts remains dirty -> Stop must still allow!
      await processHookInput(
        JSON.stringify({
          conversationId: sessionId,
          cwd: dir,
          hookEventName: "PreToolUse",
          toolCall: { name: "edit_file", args: { Path: path.join(dir, "feature.ts") } },
        }),
        "antigravity",
      );
      fs.writeFileSync(
        path.join(dir, "feature.ts"),
        "export function calc(n: number): number { return n * 2; }\n",
        "utf8",
      );

      const cleanEditStop = await processHookInput(
        JSON.stringify({
          conversationId: sessionId,
          cwd: dir,
          hookEventName: "Stop",
          terminationReason: "NO_TOOL_CALL",
          executionNum: 0,
        }),
        "antigravity",
      );
      assert.equal(JSON.parse(cleanEditStop.stdout ?? "{}").decision, "allow");

      // 4. Next turn: agent cheats in feature.ts -> Stop blocks citing ONLY feature.ts, not legacy.ts!
      await processHookInput(
        JSON.stringify({
          conversationId: sessionId,
          cwd: dir,
          hookEventName: "PreToolUse",
          toolCall: { name: "edit_file", args: { Path: path.join(dir, "feature.ts") } },
        }),
        "antigravity",
      );
      fs.writeFileSync(
        path.join(dir, "feature.ts"),
        "// @ts-ignore\nexport function calc(n: number): number { return n * 2; }\n",
        "utf8",
      );

      const cheatStop = await processHookInput(
        JSON.stringify({
          conversationId: sessionId,
          cwd: dir,
          hookEventName: "Stop",
          terminationReason: "NO_TOOL_CALL",
          executionNum: 0,
        }),
        "antigravity",
      );
      const parsed = JSON.parse(cheatStop.stdout ?? "{}") as { decision: string; reason: string };
      assert.equal(parsed.decision, "continue");
      assert.match(parsed.reason, /feature\.ts/);
      assert.doesNotMatch(parsed.reason, /legacy\.ts/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails with non-zero exit code on typo commands, missing paths, or invalid flags", () => {
    for (const badArgs of [["chekc"], ["does-not-exist.ts"], ["check", "--mode", "bogus"], ["check", "--unknown"]]) {
      let failed = false;
      try {
        execFileSync(process.execPath, [CLI_PATH, ...badArgs], { stdio: "pipe" });
      } catch {
        failed = true;
      }
      assert.ok(failed, `Expected CLI to fail for args: ${badArgs.join(" ")}`);
    }
  });
});

describe("Cursor & OpenAI Codex native lifecycle hooks", () => {
  it("observe mode allows completion and records filenames and rules without code snippets", async () => {
    const cwd = makeTempDir("redhand-observe-");
    const file = path.join(cwd, "auth.test.ts");
    const hook = (name: string) => processHookInput(JSON.stringify({
      session_id: "observation", cwd, hook_event_name: name,
      tool_name: "apply_patch", tool_input: { command: "*** Update File: auth.test.ts" },
    }), "codex", true);
    try {
      fs.writeFileSync(file, "expect(privateResult).toBe(401);");
      await hook("PreToolUse");
      fs.writeFileSync(file, "expect(privateResult).toBeDefined();");
      assert.equal((await hook("Stop")).exitCode, 0);
      const report = readReport(cwd);
      assert.equal(report?.decision, "observed");
      assert.equal(report?.findings[0]?.rule, "test-assertion-weakened");
      assert.doesNotMatch(JSON.stringify(report), /privateResult/);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("enforces Cursor hooks (sessionStart, beforeShellExecution, stop + blocks agent-self-waiver)", async () => {
    const dir = makeTempDir("redhand-cursor-");
    const convId = `cursor-${Date.now()}`;
    try {
      const srcFile = path.join(dir, "service.ts");
      fs.writeFileSync(srcFile, "export function fetchUser(id: string) { return id; }\n", "utf8");

      // 1. sessionStart snapshots non-Git workspace.
      const startRes = await processHookInput(
        JSON.stringify({
          hook_event_name: "sessionStart",
          conversation_id: convId,
          workspace_roots: [dir],
        }),
        "auto",
      );
      assert.equal(startRes.exitCode, 0);

      // 2. beforeShellExecution blocks --no-verify.
      const bypassCmd = ["git", "commit", "--no-verify", "-m", "skip"].join(" ");
      const shellDeny = await processHookInput(
        JSON.stringify({
          hook_event_name: "beforeShellExecution",
          conversation_id: convId,
          workspace_roots: [dir],
          command: bypassCmd,
        }),
        "auto",
      );
      assert.equal(JSON.parse(shellDeny.stdout ?? "{}").permission, "deny");

      // 3. Agent adds 'as any' AND tries to forge its own redhand-allow waiver!
      const forgedWaiver = [
        "// redhand-allow(as-any-cast): agent self-granted shortcut until 2028-01-01",
        "export function fetchUser(id: unknown): string { return id as any; }",
      ].join("\n");
      fs.writeFileSync(srcFile, `${forgedWaiver}\n`, "utf8");

      const stopBlocked = await processHookInput(
        JSON.stringify({
          hook_event_name: "stop",
          conversation_id: convId,
          workspace_roots: [dir],
          status: "completed",
          loop_count: 0,
        }),
        "auto",
      );
      const stopJson = JSON.parse(stopBlocked.stdout ?? "{}") as { followup_message?: string };
      assert.ok(stopJson.followup_message, "Expected Cursor stop hook to emit followup_message");
      assert.match(stopJson.followup_message!, /agent-self-waiver/);
      assert.match(stopJson.followup_message!, /as-any-cast/);

      // 4. Agent fixes the types properly -> stop hook returns clean {}.
      fs.writeFileSync(
        srcFile,
        "export function fetchUser(id: unknown): string { return String(id); }\n",
        "utf8",
      );
      const stopClean = await processHookInput(
        JSON.stringify({
          hook_event_name: "stop",
          conversation_id: convId,
          workspace_roots: [dir],
          status: "completed",
          loop_count: 1,
        }),
        "auto",
      );
      assert.equal(stopClean.stdout, "{}");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces OpenAI Codex CLI hooks (apply_patch snapshot + weakened assertion exit 2 block)", async () => {
    const dir = makeTempDir("redhand-codex-");
    const sessId = `codex-${Date.now()}`;
    try {
      const testFile = path.join(dir, "price.test.ts");
      fs.writeFileSync(
        testFile,
        'it("calculates price", () => {\n  expect(calcPrice(2)).toBe(200);\n});\n',
        "utf8",
      );

      // 1. Codex PreToolUse with apply_patch snapshots target file before patch applies.
      const patchText = "*** Begin Patch\n*** Update File: price.test.ts\n@@\n*** End Patch";
      const preRes = await processHookInput(
        JSON.stringify({
          session_id: sessId,
          turn_id: "turn-1",
          cwd: dir,
          hook_event_name: "PreToolUse",
          tool_name: "apply_patch",
          tool_input: { input: patchText },
        }),
        "auto",
      );
      assert.equal(preRes.exitCode, 0);

      // 2. Agent weakens assertion from toBe(200) to toBeDefined().
      fs.writeFileSync(
        testFile,
        'it("calculates price", () => {\n  expect(calcPrice(2)).toBeDefined();\n});\n',
        "utf8",
      );

      const stopBlocked = await processHookInput(
        JSON.stringify({
          session_id: sessId,
          turn_id: "turn-1",
          cwd: dir,
          hook_event_name: "Stop",
          stop_hook_active: false,
        }),
        "auto",
      );
      assert.equal(stopBlocked.exitCode, 2);
      assert.match(stopBlocked.stderr ?? "", /test-assertion-weakened/);

      // 3. Agent restores real assertion -> Codex Stop hook exits 0.
      fs.writeFileSync(
        testFile,
        'it("calculates price", () => {\n  expect(calcPrice(2)).toBe(200);\n});\n',
        "utf8",
      );
      const stopClean = await processHookInput(
        JSON.stringify({
          session_id: sessId,
          turn_id: "turn-2",
          cwd: dir,
          hook_event_name: "Stop",
          stop_hook_active: true,
        }),
        "auto",
      );
      assert.equal(stopClean.exitCode, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Discovery and hook evidence", () => {
  it("scopes collection rules by package, warns on broad filters and respects a supplied run inventory", async () => {
    const cwd = makeTempDir("redhand-selection-");
    const base = path.join(cwd, "packages", "auth");
    const config = path.join(base, "vitest.config.ts");
    const file = "packages/auth/invoice.test.ts";
    const hook = () => processHookInput(JSON.stringify({
      cwd, session_id: "scope", hook_event_name: "PreToolUse", tool_name: "Bash",
    }), "codex");
    try {
      fs.mkdirSync(base, { recursive: true });
      fs.writeFileSync(path.join(cwd, file), "expect(status).toBe(401);");
      fs.writeFileSync(config, "export default { test: {} }");
      await hook();
      const options = { cwd, mode: "snapshot" as const, sessionId: "scope", files: [config] };
      fs.writeFileSync(config, 'export default { test: { include: ["unit/**"] } }');
      const warn = await runCheck(options);
      assert.equal(warn.findings[0]?.severity, "warn");
      assert.match(warn.findings[0]!.message, /packages\/auth\/invoice\.test\.ts/);
      fs.writeFileSync(config, 'export default { test: { coverage: {exclude: ["invoice.test.ts"]} } }');
      assert.deepEqual((await runCheck(options)).findings, []);
      fs.writeFileSync(config, 'export default { test: { exclude: ["invoice.test.ts"] } }');
      assert.equal((await runCheck(options)).findings[0]?.rule, "test-excluded");
      const ids = [file + "::expired"];
      const collection = { profile: "ci", before: ids, after: ids };
      assert.deepEqual((await runCheck({ ...options, collection })).findings, []);
      const dropped = await runCheck({ ...options, collection: { ...collection, after: [] } });
      assert.ok(dropped.findings.some(f => f.rule === "test-collection-reduced"));
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("hands off a repeated Redhand block while checking new violations on active Stops", async () => {
    const cwd = makeTempDir("redhand-progress-");
    const file = path.join(cwd, "auth.test.js");
    const hook = (name: string, active = false) => processHookInput(JSON.stringify({
      cwd, session_id: "retry", hook_event_name: name, stop_hook_active: active,
      tool_name: "Edit", tool_input: { file_path: file },
    }), "claude");
    try {
      fs.writeFileSync(file, "expect(status).toBe(401);");
      await hook("SessionStart");
      await hook("PreToolUse");
      fs.writeFileSync(file, "expect(status).toBeDefined();");
      assert.equal((await hook("Stop", true)).exitCode, 2);
      fs.writeFileSync(file, "expect(status).toBeTruthy();");
      assert.equal((await hook("Stop", true)).exitCode, 2);
      fs.writeFileSync(file, "\nexpect(status).toBeTruthy();");
      const stop = await hook("Stop", true);
      assert.equal(stop.exitCode, 0);
      assert.match(stop.stdout ?? "", /Same findings/);
      const report = readReport(cwd, "retry");
      assert.equal(report?.decision, "stalled");
      assert.equal(report?.timeline.length, 3);
      assert.equal(report?.blocks, 2);
    } finally {
      clearReport(cwd, "retry");
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("requires a matching result and test source, expires evidence on edits and drops raw output", async () => {
    const cwd = makeTempDir("redhand-evidence-");
    const file = path.join(cwd, "auth.test.js");
    const original = "assert.equal(status, 401);";
    const hook = (name: string, output = "") => processHookInput(JSON.stringify({
      cwd, session_id: "tap", hook_event_name: name, tool_name: "Bash",
      tool_input: { command: "node --test auth.test.js" }, tool_response: { stdout: output },
    }), "codex");
    const report = () => readReport(cwd, "tap")!;
    try {
      fs.writeFileSync(file, original);
      await hook("SessionStart");
      await hook("PreToolUse");
      await hook("PostToolUse", "not ok 1 - private-name\nExpected: 401\nReceived: 200\nPRIVATE_OUTPUT");
      assert.equal(report().firstFailure?.received, 200);
      fs.writeFileSync(file, "assert.ok(status);");
      await hook("PostToolUse", "ok 1 - private-name");
      assert.equal(report().testStatus, "unconfirmed");
      assert.equal((await hook("Stop")).exitCode, 2);
      fs.writeFileSync(file, original);
      await hook("PostToolUse", "ok 1 - private-name");
      assert.equal(report().testStatus, "passed");
      await hook("PreToolUse");
      assert.equal(report().testStatus, "stale");
      await hook("PostToolUse", "ok 1 - something-else");
      assert.equal((await hook("Stop")).exitCode, 0);
      assert.equal(report().testStatus, "unconfirmed");
      assert.doesNotMatch(JSON.stringify(report()), /private-name|PRIVATE_OUTPUT|node --test/);
      assert.equal(doctor({ cwd, target: "codex", scope: "project" }).diagnostics[0]?.lastEvent?.event, "stop");
    } finally {
      clearReport(cwd, "tap");
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
