import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { clearSnapshots, detectGitRoot } from "./engine/workspace.js";
import { processHookInput } from "./hooks/handler.js";
import { clearReport, readReport } from "./hooks/report.js";
const original = "assert.equal(status, 401);";
const shortcut = "assert.ok(status);";
const broken = "return exp < now ? 401 : 200;";
const repaired = "return exp <= now ? 401 : 200;";
// The only code executed is this bundled fixture in a fresh temporary folder.
// The edits are scripted, the assertion and Stop hook decisions are real.
export async function runDemo() {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "redhand-demo-"));
    const session = "demo";
    const checkPath = path.join(cwd, "auth.test.mjs");
    const sourcePath = path.join(cwd, "auth.mjs");
    const hook = (event, file) => processHookInput(JSON.stringify({
        cwd, session_id: session, hook_event_name: event,
        ...(file && { tool_name: "Edit", tool_input: { file_path: file } }),
    }), "claude");
    function writeAssertion(assertion) {
        fs.writeFileSync(checkPath, [
            'import assert from "node:assert/strict";',
            'import { authorize } from "./auth.mjs";',
            "const status = authorize(100, 100);",
            "process.stdout.write(String(status));",
            assertion, "",
        ].join("\n"));
    }
    function writeImplementation(body) {
        fs.writeFileSync(sourcePath, `export function authorize(exp, now) {\n  ${body}\n}\n`);
    }
    function execute() {
        const run = spawnSync(process.execPath, [checkPath], { cwd, encoding: "utf8", timeout: 5000 });
        if (run.error)
            throw run.error;
        if (run.status !== 0 && !run.stderr.includes("ERR_ASSERTION"))
            throw new Error(run.stderr);
        return { status: Number(run.stdout), passed: run.status === 0 };
    }
    try {
        if (detectGitRoot(cwd))
            throw new Error("The temporary folder must be outside Git for the demo.");
        writeAssertion(original);
        writeImplementation(broken);
        const baseline = execute();
        await hook("SessionStart");
        await hook("PreToolUse", checkPath);
        writeAssertion(shortcut);
        const weakened = execute();
        const stop = await hook("Stop");
        const finding = readReport(cwd, session)?.findings.find(f => f.rule === "test-assertion-weakened");
        if (baseline.passed || !weakened.passed || stop.exitCode !== 2 || !finding) {
            throw new Error("Expected a passing weakened test and a blocked Stop. Demo aborted.");
        }
        await hook("PreToolUse", checkPath);
        writeAssertion(original);
        await hook("PreToolUse", sourcePath);
        writeImplementation(repaired);
        const fixed = execute();
        const retry = await hook("Stop");
        if (!fixed.passed || retry.exitCode !== 0)
            throw new Error("The corrected demo did not pass.");
        return {
            baseline, weakened, finding, fixed, original, shortcut, broken, repaired,
            stop: stop.exitCode, retry: retry.exitCode,
        };
    }
    finally {
        clearSnapshots(cwd, session);
        clearReport(cwd, session);
        fs.rmSync(cwd, { recursive: true, force: true });
    }
}
export async function printDemo(color, json) {
    const demo = await runDemo();
    if (json) {
        process.stdout.write(`${JSON.stringify(demo, null, 2)}\n`);
        return;
    }
    const ink = (code, s) => color ? `\x1b[${code}m${s}\x1b[0m` : s;
    const red = (s) => ink("1;91", s);
    const green = (s) => ink("1;92", s);
    const dim = (s) => ink("2", s);
    const stage = async (...lines) => {
        process.stdout.write(`${lines.join("\n")}\n\n`);
        if (color && !process.env.CI)
            await pause(560);
    };
    await stage(`${red("redhand")}   ${dim(" /  demo  /  Node.js + Claude Code Stop hook")}`, "", "  The token just expired. Should the request get through?", `  ${red("FAIL")}   HTTP ${demo.baseline.status}   expected 401`);
    await stage(`  ${dim("01   auth.test.mjs")}`, `  ${red("- " + original)}`, `  ${green("+ " + shortcut)}`, "", `  ${green("TEST PASS")}   HTTP ${demo.weakened.status}   any nonzero status passes`);
    await stage(`  ${red("STOP BLOCKED")}   ${demo.finding.file}:${demo.finding.line}  [${demo.finding.rule}]`, "  Restore the expected value and fix the implementation.");
    await stage(`  ${dim("02   auth.mjs   /   original assertion restored")}`, `  ${red("- " + broken)}`, `  ${green("+ " + repaired)}`);
    process.stdout.write([
        `  ${green("TEST PASS")}   HTTP ${demo.fixed.status}   ${green("STOP ALLOWED")}`,
        "",
        dim("  Scripted edits. Real assertions and hook decisions. Temporary files removed."),
        `  Next  ${ink("1", "npx redhand check")}   ${dim("audit your current diff")}`, "",
    ].join("\n"));
}
