#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { version as VERSION } from "./package.js";
import { printDemo } from "./demo.js";
import { clearReport, readReport, formatReport } from "./hooks/report.js";
import { DEFAULT_CONFIG, loadConfig } from "./config.js";
import { analyzeBlastRadius } from "./engine/detectors/blastRadius.js";
import { runCheck } from "./engine/runner.js";
import { captureFolderBaseline, clearSnapshots, detectGitRoot } from "./engine/workspace.js";
import { formatMarkdown, formatSarif, formatTerminal } from "./format.js";
import { runHookFromStdin } from "./hooks/handler.js";
import { runInstall, doctor } from "./installer/setup.js";
import { startMcpServer } from "./mcp/server.js";
const HELP = `redhand v${VERSION} — catch AI coding agents cutting corners before they claim "Done"

Usage:
  redhand demo                     Replay a real Stop hook in a temporary project
  redhand [check] [path...]        Check changes in a directory or selected files
  redhand scan [path...] [options]  Scan an entire folder or specific files (no Git needed)
  redhand blast <file>              Show exported symbols and every dependent file
  redhand snapshot [dir] [--clear]  Capture or clear baseline snapshot for a non-Git folder
  redhand install [options]         Install hooks, skills, and MCP config into your agents
  redhand update [options]         Upgrade installed hooks or restore the last update
  redhand doctor [options]          Inspect installed hook and skill configuration
  redhand report [dir] [--clear]    Show or clear the latest report (optional --session <id>)
  redhand uninstall [options]       Remove Redhand entries from agent settings or Git
  redhand init                      Create a starter .redhand.json config file
  redhand hook [--platform ...]     Lifecycle hook entrypoint (reads JSON on stdin)
  redhand mcp                       Start the built-in STDIO MCP server

Options:
  --mode <auto|git|snapshot|scan>   Override workspace diff mode
  --base <ref>                      Git base ref for PR/branch checks (e.g. origin/main)
  --staged                         Check the Git index for a pre-commit hook
  --session <id>                   Use a named snapshot, Git hook baseline or report
  --collection <file>              Compare collected test IDs from one trusted JSON manifest
  --format <terminal|json|sarif|md> Output format (default: terminal)
  --verify-packages                 Check newly added npm/PyPI packages against registries
  --fail-on-warn                    Exit non-zero on warnings as well as errors
  --no-color                        Disable ANSI colors
  --target <all|antigravity|claude|codex|cursor|git>
  --scope <project|global>          Install scope (default: project)
  --check-updates                  Opt in to a daily GitHub release check with doctor
  --rollback                       Undo the last update in the chosen scope offline
  --dry-run                        Preview install, uninstall or update without writing
  --observe                        Record hook findings without blocking the agent
  -v, --version                     Print version
  -h, --help                        Show help
`;
const KNOWN_COMMANDS = new Set([
    "demo",
    "doctor",
    "update",
    "report",
    "uninstall",
    "check",
    "scan",
    "blast",
    "snapshot",
    "hook",
    "mcp",
    "install",
    "init",
]);
const VALUE_FLAGS = new Set(["mode", "base", "format", "platform", "target", "scope", "session", "collection"]);
const BOOL_FLAGS = new Set([
    "help",
    "version",
    "verify-packages",
    "fail-on-warn",
    "no-color",
    "clear",
    "staged",
    "dry-run",
    "check-updates",
    "rollback",
    "observe",
]);
const VALID_MODES = new Set(["auto", "git", "snapshot", "scan"]);
const VALID_FORMATS = new Set(["terminal", "json", "sarif", "md", "markdown"]);
const VALID_PLATFORMS = new Set(["auto", "antigravity", "claude", "codex", "cursor"]);
const VALID_TARGETS = new Set(["all", "antigravity", "claude", "codex", "cursor", "git"]);
const VALID_SCOPES = new Set(["project", "global"]);
function failCli(message) {
    throw new Error(message);
}
function parseArgs(argv) {
    const flags = new Map();
    const positionals = [];
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i] ?? "";
        if (arg === "-h" || arg === "--help") {
            flags.set("help", true);
        }
        else if (arg === "-v" || arg === "--version") {
            flags.set("version", true);
        }
        else if (arg.startsWith("--")) {
            const eq = arg.indexOf("=");
            if (eq !== -1) {
                const key = arg.slice(2, eq);
                const val = arg.slice(eq + 1);
                if (!VALUE_FLAGS.has(key) && !BOOL_FLAGS.has(key)) {
                    failCli(`Unknown option '--${key}'. Run 'redhand --help' for usage.`);
                }
                if (BOOL_FLAGS.has(key)) {
                    flags.set(key, val !== "false" && val !== "0");
                }
                else {
                    if (!val)
                        failCli(`Option '--${key}' requires a value.`);
                    flags.set(key, val);
                }
            }
            else {
                const key = arg.slice(2);
                if (!VALUE_FLAGS.has(key) && !BOOL_FLAGS.has(key)) {
                    failCli(`Unknown option '--${key}'. Run 'redhand --help' for usage.`);
                }
                if (VALUE_FLAGS.has(key)) {
                    const next = argv[i + 1];
                    if (!next || next.startsWith("-")) {
                        failCli(`Option '--${key}' requires a value.`);
                    }
                    flags.set(key, next);
                    i++;
                }
                else {
                    flags.set(key, true);
                }
            }
        }
        else if (arg.startsWith("-") && arg.length > 1) {
            failCli(`Unknown short flag '${arg}'. Run 'redhand --help' for usage.`);
        }
        else {
            positionals.push(arg);
        }
    }
    const first = positionals[0];
    if (first && KNOWN_COMMANDS.has(first)) {
        return {
            command: first,
            explicitCommand: true,
            positionals: positionals.slice(1),
            flags,
        };
    }
    return { command: "check", explicitCommand: false, positionals, flags };
}
function stringFlag(flags, key) {
    const val = flags.get(key);
    return typeof val === "string" ? val : undefined;
}
function boolFlag(flags, key) {
    return flags.get(key) === true;
}
function validateChoice(name, value, allowed) {
    if (!allowed.has(value)) {
        failCli(`Invalid --${name} '${value}'. Expected one of: ${[...allowed].join(", ")}.`);
    }
}
async function main() {
    const { command, explicitCommand, positionals, flags } = parseArgs(process.argv.slice(2));
    if (boolFlag(flags, "version")) {
        process.stdout.write(`${VERSION}\n`);
        return;
    }
    if (boolFlag(flags, "help")) {
        process.stdout.write(HELP);
        return;
    }
    const useColor = !boolFlag(flags, "no-color") && !process.env.NO_COLOR && Boolean(process.stdout.isTTY);
    const observe = boolFlag(flags, "observe");
    const dryRun = boolFlag(flags, "dry-run");
    const json = stringFlag(flags, "format") === "json";
    if (dryRun && !["install", "uninstall", "update"].includes(command))
        failCli("Use --dry-run with install, uninstall or update.");
    if (flags.has("check-updates") && command !== "doctor")
        failCli("--check-updates requires doctor.");
    if (flags.has("rollback") && command !== "update")
        failCli("--rollback requires update.");
    if (command === "update") {
        for (const flag of flags.keys()) {
            if (!["dry-run", "rollback", "scope", "target", "format", "no-color"].includes(flag))
                failCli(`Unsupported update option --${flag}.`);
        }
    }
    if (observe && !["install", "hook", "check"].includes(command))
        failCli("--observe requires install, hook or check.");
    if (["install", "uninstall", "update", "doctor", "demo"].includes(command) && positionals.length) {
        failCli(`Unexpected argument '${positionals[0]}'. Use --target for integrations.`);
    }
    if (["report", "update", "doctor", "demo"].includes(command) && !["terminal", "json"].includes(stringFlag(flags, "format") ?? "terminal")) {
        failCli(`${command} supports --format terminal or json.`);
    }
    if (command === "demo") {
        await printDemo(useColor, json);
        return;
    }
    if (command === "report") {
        const dir = path.resolve(positionals[0] ?? process.cwd());
        const root = detectGitRoot(dir) ?? dir;
        if (boolFlag(flags, "clear")) {
            clearReport(root, stringFlag(flags, "session"));
            process.stdout.write(json ? '{"cleared":true}\n' : "Report cleared.\n");
            return;
        }
        const report = readReport(root, stringFlag(flags, "session"));
        process.stdout.write((json ? JSON.stringify(report ?? null, null, 2)
            : report ? formatReport(report) : "No hook report for this workspace yet.") + "\n");
        return;
    }
    if (command === "hook") {
        const platform = stringFlag(flags, "platform") ?? "auto";
        validateChoice("platform", platform, VALID_PLATFORMS);
        await runHookFromStdin(platform, observe);
        return;
    }
    if (command === "mcp") {
        startMcpServer();
        return;
    }
    if (command === "init") {
        const target = path.join(process.cwd(), ".redhand.json");
        if (fs.existsSync(target)) {
            failCli(`.redhand.json already exists in ${process.cwd()}`);
        }
        const starter = {
            ignore: ["generated", "fixtures"],
            disabledDetectors: [],
            disabledRules: [],
            failOnWarn: DEFAULT_CONFIG.failOnWarn,
            verifyPackages: DEFAULT_CONFIG.verifyPackages,
            maxStopBlocks: DEFAULT_CONFIG.maxStopBlocks,
        };
        fs.writeFileSync(target, `${JSON.stringify(starter, null, 2)}\n`, "utf8");
        process.stdout.write(`Created ${target}\n`);
        return;
    }
    if (command === "snapshot") {
        const dir = path.resolve(positionals[0] ?? process.cwd());
        if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
            failCli(`Directory not found: ${positionals[0] ?? dir}`);
        }
        const sessionId = stringFlag(flags, "session");
        if (boolFlag(flags, "clear")) {
            clearSnapshots(dir, sessionId);
            process.stdout.write(`Cleared snapshot baseline for ${dir}\n`);
            return;
        }
        const count = captureFolderBaseline(dir, loadConfig(dir), sessionId);
        process.stdout.write(`Captured baseline snapshot for ${count} file(s) in ${dir}\n`);
        return;
    }
    if (command === "blast") {
        const targetFile = positionals[0];
        if (!targetFile) {
            failCli("Usage: redhand blast <file>");
        }
        const cwd = process.cwd();
        const absTarget = path.resolve(cwd, targetFile);
        if (!fs.existsSync(absTarget) || !fs.statSync(absTarget).isFile()) {
            failCli(`File not found: ${targetFile}`);
        }
        const rel = path.relative(cwd, absTarget);
        const report = analyzeBlastRadius(cwd, rel, loadConfig(cwd));
        const fmt = (stringFlag(flags, "format") ?? "terminal").toLowerCase();
        validateChoice("format", fmt, VALID_FORMATS);
        if (fmt === "json") {
            process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
            return;
        }
        process.stdout.write(`Target: ${report.target}\n`);
        process.stdout.write(`Exports (${report.exports.length}): ${report.exports.map((e) => (e.minArity !== undefined ? `${e.name}(${e.minArity}+)` : e.name)).join(", ") || "none"}\n`);
        process.stdout.write(`Dependents (${report.dependents.length}):\n`);
        for (const d of report.dependents) {
            const syms = d.importedSymbols.length > 0 ? ` [${d.importedSymbols.join(", ")}]` : "";
            process.stdout.write(`  ${d.file}:${d.line}${syms}\n`);
        }
        return;
    }
    if (["install", "uninstall", "update", "doctor"].includes(command)) {
        const target = stringFlag(flags, "target") ?? "all";
        const scope = stringFlag(flags, "scope") ?? "project";
        validateChoice("target", target, VALID_TARGETS);
        validateChoice("scope", scope, VALID_SCOPES);
        if (target === "git" && scope === "global")
            failCli("Git hooks require --scope project.");
        const options = { cwd: process.cwd(), target: target, scope: scope };
        if (command === "update") {
            const { update } = await import("./installer/update.js");
            const result = await update({ ...options, dryRun, rollback: boolFlag(flags, "rollback") });
            if (json)
                process.stdout.write(JSON.stringify(result, null, 2) + "\n");
            else {
                const lines = [`Redhand update  /  ${result.status}  /  ${scope}`];
                if ("latest" in result) {
                    lines.push(`CLI ${result.current} (${result.channel})  ·  latest ${result.latest}`);
                    for (const t of result.targets)
                        lines.push(`  ${t.target} (${t.mode})  ${t.channel} ${t.installed ?? ""}`);
                    lines.push(`Engine: ${path.join(result.destination, "dist", "cli.js")}`);
                }
                if ("backup" in result)
                    lines.push(`Backup: ${result.backup}`);
                if ("hints" in result)
                    lines.push(...result.hints);
                if ("files" in result)
                    for (const file of result.files)
                        lines.push("  " + file);
                if (["updated", "rolled-back"].includes(result.status))
                    lines.push("Restart the agent and review hook permissions.");
                process.stdout.write(lines.join("\n") + "\n");
            }
            return;
        }
        if (command === "doctor") {
            const check = flags.has("check-updates") ? boolFlag(flags, "check-updates") : process.env.REDHAND_CHECK_UPDATES === "1";
            const update = check ? await (await import("./installer/releases.js")).notification(VERSION) : undefined;
            const result = { ...doctor(options), update };
            const lines = result.diagnostics.map(d => `${d.target.padEnd(13)}${d.status}${d.mode ? " (" + d.mode + ")" : ""}   ${d.reason ?? d.file}` +
                (d.channel ? `  ${d.channel} ${d.installed ?? ""}` : "") +
                (d.lastEvent ? `  last event ${d.lastEvent.event} at ${d.lastEvent.at} (v${d.lastEvent.version})`
                    : d.target === "git" ? "" : "  no recent hook event"));
            if (update)
                lines.push(update.status === "available"
                    ? `Redhand v${update.latest} available (CLI v${VERSION}). Preview with redhand update --dry-run.`
                    : `Update check: ${update.status} (CLI v${VERSION}).`);
            lines.push("Past activity does not confirm current hook trust. Review permissions in your agent.");
            process.stdout.write((json ? JSON.stringify(result, null, 2) : lines.join("\n")) + "\n");
            if (!result.diagnostics.some(d => d.status === "configured") ||
                result.diagnostics.some(d => ["invalid", "needs-update"].includes(d.status)))
                process.exitCode = 1;
            return;
        }
        const actions = runInstall({ ...options, dryRun, observe, uninstall: command === "uninstall" });
        if (json) {
            process.stdout.write(JSON.stringify(actions, null, 2) + "\n");
            return;
        }
        for (const a of actions) {
            process.stdout.write(`[${a.status}] ${a.target.padEnd(12)} ${a.path}\n`);
            if (a.note)
                process.stdout.write(`     ${a.note}\n`);
        }
        return;
    }
    const isScan = command === "scan";
    let cwd = process.cwd();
    let explicitFiles;
    for (const pos of positionals) {
        const resolved = path.resolve(pos);
        if (!fs.existsSync(resolved)) {
            if (!explicitCommand && positionals.length === 1 && /^[a-z-]+$/i.test(pos)) {
                failCli(`Unknown command or missing path '${pos}'. Run 'redhand --help' for usage.`);
            }
            if (!explicitCommand || isScan)
                failCli(`Path not found: ${pos}`);
        }
    }
    if (positionals.length === 1) {
        const p = path.resolve(positionals[0]);
        if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
            cwd = p;
        }
        else {
            explicitFiles = [positionals[0]];
        }
    }
    else if (positionals.length > 1) {
        explicitFiles = [];
        for (const pos of positionals) {
            const p = path.resolve(pos);
            if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
                failCli(`When passing multiple paths to '${command}', pass files rather than directories (${pos}).`);
            }
            explicitFiles.push(pos);
        }
    }
    const rawMode = isScan ? "scan" : (stringFlag(flags, "mode") ?? "auto");
    validateChoice("mode", rawMode, VALID_MODES);
    const fmt = (stringFlag(flags, "format") ?? "terminal").toLowerCase();
    validateChoice("format", fmt, VALID_FORMATS);
    const manifest = stringFlag(flags, "collection");
    if (manifest && command !== "check")
        failCli("--collection requires check.");
    const result = await runCheck({
        collection: manifest ? JSON.parse(fs.readFileSync(manifest, "utf8")) : undefined,
        cwd,
        mode: rawMode,
        baseRef: stringFlag(flags, "base"),
        sessionId: stringFlag(flags, "session"),
        gitSessionScoped: flags.has("session"),
        staged: boolFlag(flags, "staged"),
        verifyPackages: flags.has("verify-packages") ? boolFlag(flags, "verify-packages") : undefined,
        failOnWarn: boolFlag(flags, "fail-on-warn") ? true : undefined,
        files: explicitFiles,
    });
    if (fmt === "json") {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    }
    else if (fmt === "sarif") {
        process.stdout.write(`${formatSarif(result)}\n`);
    }
    else if (fmt === "md" || fmt === "markdown") {
        process.stdout.write(`${formatMarkdown(result)}\n`);
    }
    else {
        process.stdout.write(`${formatTerminal(result, Boolean(useColor))}\n`);
    }
    if (!result.passed && !observe) {
        process.exitCode = 1;
    }
}
main().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`redhand: ${msg}\n`);
    process.exitCode = 1;
});
