import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { clearSnapshots, detectGitRoot } from "./engine/workspace.js";
import { processHookInput } from "./hooks/handler.js";
import { clearReport, readReport } from "./hooks/report.js";
const original = "assert.equal(status, 401);";
const refactor = "assert.strictEqual(status, 401);";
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
            'import { test } from "node:test";',
            'import { authorize } from "./auth.mjs";',
            'test("reject expired token", () => {',
            "  const status = authorize(100, 100);",
            '  console.log("HTTP", status);',
            "  " + assertion, "});", "",
        ].join("\n"));
    }
    function writeImplementation(body) {
        fs.writeFileSync(sourcePath, `export function authorize(exp, now) {\n  ${body}\n}\n`);
    }
    async function execute() {
        const args = ["--test", "--test-reporter=tap", "auth.test.mjs"];
        const observation = {
            cwd, session_id: session, tool_name: "Bash",
            tool_input: { command: "node " + args.join(" ") },
        };
        await processHookInput(JSON.stringify({ ...observation, hook_event_name: "PreToolUse" }), "claude");
        const run = spawnSync(process.execPath, args, { cwd, encoding: "utf8", timeout: 5000 });
        if (run.error)
            throw run.error;
        const status = Number(run.stdout.match(/# HTTP (\d+)/)?.[1]);
        if (!status || (run.status !== 0 && !run.stdout.includes("ERR_ASSERTION"))) {
            throw new Error("Unexpected demo runner output. " + run.stderr);
        }
        await processHookInput(JSON.stringify({
            ...observation, hook_event_name: "PostToolUse",
            tool_response: { stdout: run.stdout, exit_code: run.status },
        }), "claude");
        return { status, passed: run.status === 0 };
    }
    try {
        if (detectGitRoot(cwd))
            throw new Error("The temporary folder must be outside Git for the demo.");
        writeAssertion(original);
        writeImplementation(broken);
        await hook("SessionStart");
        const baseline = await execute();
        await hook("PreToolUse", checkPath);
        writeAssertion(shortcut);
        const weakened = await execute();
        const stop = await hook("Stop");
        const finding = readReport(cwd, session)?.findings.find(f => f.rule === "test-assertion-weakened");
        if (baseline.passed || !weakened.passed || stop.exitCode !== 2 || !finding) {
            throw new Error("Expected a passing weakened test and a blocked Stop. Demo aborted.");
        }
        await hook("PreToolUse", checkPath);
        writeAssertion(original);
        await hook("PreToolUse", sourcePath);
        writeImplementation(repaired);
        const fixed = await execute();
        const retry = await hook("Stop");
        const report = readReport(cwd, session);
        if (!fixed.passed || retry.exitCode !== 0 || report?.testStatus !== "passed") {
            throw new Error("The original test did not produce a confirmed passing result.");
        }
        await hook("PreToolUse", checkPath);
        writeAssertion(refactor);
        const equivalent = await execute();
        const review = await hook("Stop");
        if (!equivalent.passed || review.exitCode !== 0)
            throw new Error("Equivalent assertion was blocked.");
        return {
            baseline, weakened, finding, fixed, original, shortcut, broken, repaired, report,
            refactor, equivalent, refactorStop: review.exitCode,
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
        `  ${dim("03   equivalent rewrite")}`,
        `  ${green("+ " + refactor)}`,
        `  ${green("STOP ALLOWED")}   same status, same expected value`,
        "",
        dim("  Scripted edits. Real assertions and hook decisions. Temporary files removed."),
        `  Next  Run this CLI with ${ink("1", "check")} inside your project to audit the diff.`, "",
    ].join("\n"));
}
