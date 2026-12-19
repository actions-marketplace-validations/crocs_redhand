import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
function getPackageRoot() {
    let dir = path.dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 6; i++) {
        if (fs.existsSync(path.join(dir, "package.json"))) {
            return dir;
        }
        const parent = path.dirname(dir);
        if (parent === dir)
            break;
        dir = parent;
    }
    return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
}
function getCliCommand() {
    const pkgRoot = getPackageRoot();
    const distCli = path.join(pkgRoot, "dist", "cli.js");
    if (fs.existsSync(distCli)) {
        const posixCli = distCli.replace(/\\/g, "/");
        return { command: "node", argsPrefix: [distCli], shellCmd: `node "${posixCli}"` };
    }
    return { command: "npx", argsPrefix: ["-y", "redhand"], shellCmd: "npx -y redhand" };
}
function readJsonSafe(filePath) {
    try {
        return JSON.parse(fs.readFileSync(filePath, "utf8"));
    }
    catch {
        return {};
    }
}
function writeJson(filePath, data) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}
function copyIfExists(src, dest) {
    if (!fs.existsSync(src))
        return;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
}
function installAntigravity(cwd, scope) {
    const pkgRoot = getPackageRoot();
    const cli = getCliCommand();
    const baseDir = scope === "global"
        ? path.join(os.homedir(), ".gemini", "config", "plugins", "redhand")
        : path.join(cwd, ".agents", "plugins", "redhand");
    fs.mkdirSync(path.join(baseDir, "skills", "redhand"), { recursive: true });
    fs.mkdirSync(path.join(baseDir, "rules"), { recursive: true });
    copyIfExists(path.join(pkgRoot, "plugin.json"), path.join(baseDir, "plugin.json"));
    copyIfExists(path.join(pkgRoot, "skills", "redhand", "SKILL.md"), path.join(baseDir, "skills", "redhand", "SKILL.md"));
    copyIfExists(path.join(pkgRoot, "rules", "AGENTS.md"), path.join(baseDir, "rules", "AGENTS.md"));
    copyIfExists(path.join(pkgRoot, "assets", "logo.jpg"), path.join(baseDir, "assets", "logo.jpg"));
    writeJson(path.join(baseDir, "hooks.json"), {
        "redhand-guard": {
            SessionStart: [
                {
                    type: "command",
                    command: `${cli.shellCmd} hook --platform antigravity`,
                    timeout: 10,
                },
            ],
            PreToolUse: [
                {
                    matcher: "run_command|edit_file|write_file|write_to_file|replace_file_content|multi_replace_file_content",
                    hooks: [
                        {
                            type: "command",
                            command: `${cli.shellCmd} hook --platform antigravity`,
                            timeout: 15,
                        },
                    ],
                },
            ],
            Stop: [
                {
                    type: "command",
                    command: `${cli.shellCmd} hook --platform antigravity`,
                    timeout: 30,
                },
            ],
        },
    });
    writeJson(path.join(baseDir, "mcp_config.json"), {
        mcpServers: {
            redhand: {
                command: cli.command,
                args: [...cli.argsPrefix, "mcp"],
            },
        },
    });
    return { target: "antigravity", status: "installed", path: baseDir };
}
function installClaude(cwd, scope) {
    const pkgRoot = getPackageRoot();
    const cli = getCliCommand();
    const claudeRoot = scope === "global" ? path.join(os.homedir(), ".claude") : path.join(cwd, ".claude");
    const settingsPath = path.join(claudeRoot, "settings.json");
    copyIfExists(path.join(pkgRoot, "skills", "redhand", "SKILL.md"), path.join(claudeRoot, "skills", "redhand", "SKILL.md"));
    const settings = readJsonSafe(settingsPath);
    const hooks = (settings.hooks && typeof settings.hooks === "object"
        ? settings.hooks
        : {});
    const preCmd = `${cli.shellCmd} hook --platform claude`;
    const startList = Array.isArray(hooks.SessionStart) ? hooks.SessionStart : [];
    if (!JSON.stringify(startList).includes("redhand")) {
        startList.push({
            hooks: [{ type: "command", command: preCmd }],
        });
    }
    hooks.SessionStart = startList;
    const preList = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : [];
    if (!JSON.stringify(preList).includes("redhand")) {
        preList.push({
            matcher: "Bash|Edit|Write|MultiEdit",
            hooks: [{ type: "command", command: preCmd }],
        });
    }
    hooks.PreToolUse = preList;
    const stopList = Array.isArray(hooks.Stop) ? hooks.Stop : [];
    if (!JSON.stringify(stopList).includes("redhand")) {
        stopList.push({
            hooks: [{ type: "command", command: preCmd }],
        });
    }
    hooks.Stop = stopList;
    settings.hooks = hooks;
    writeJson(settingsPath, settings);
    return {
        target: "claude",
        status: "installed",
        path: settingsPath,
        note: `Skill installed to ${path.join(claudeRoot, "skills", "redhand", "SKILL.md")}`,
    };
}
function installCodex(cwd, scope) {
    const pkgRoot = getPackageRoot();
    const cli = getCliCommand();
    const codexRoot = scope === "global" ? path.join(os.homedir(), ".codex") : path.join(cwd, ".codex");
    const skillDest = path.join(codexRoot, "skills", "redhand", "SKILL.md");
    copyIfExists(path.join(pkgRoot, "skills", "redhand", "SKILL.md"), skillDest);
    const hooksPath = path.join(codexRoot, "hooks.json");
    const existing = readJsonSafe(hooksPath);
    const hooks = (existing.hooks && typeof existing.hooks === "object"
        ? existing.hooks
        : {});
    const hookCmd = `${cli.shellCmd} hook --platform codex`;
    const startList = Array.isArray(hooks.SessionStart) ? hooks.SessionStart : [];
    if (!JSON.stringify(startList).includes("redhand")) {
        startList.push({
            hooks: [{ type: "command", command: hookCmd }],
        });
    }
    hooks.SessionStart = startList;
    const preList = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : [];
    if (!JSON.stringify(preList).includes("redhand")) {
        preList.push({
            matcher: "Bash|apply_patch|Edit|Write",
            hooks: [{ type: "command", command: hookCmd }],
        });
    }
    hooks.PreToolUse = preList;
    const stopList = Array.isArray(hooks.Stop) ? hooks.Stop : [];
    if (!JSON.stringify(stopList).includes("redhand")) {
        stopList.push({
            hooks: [{ type: "command", command: hookCmd }],
        });
    }
    hooks.Stop = stopList;
    existing.hooks = hooks;
    writeJson(hooksPath, existing);
    return {
        target: "codex",
        status: "installed",
        path: hooksPath,
        note: `Skill installed to ${skillDest}. Run '/hooks' in Codex CLI once to trust project hooks.`,
    };
}
function installCursor(cwd, scope) {
    const pkgRoot = getPackageRoot();
    const cli = getCliCommand();
    const cursorRoot = scope === "global" ? path.join(os.homedir(), ".cursor") : path.join(cwd, ".cursor");
    copyIfExists(path.join(pkgRoot, "skills", "redhand", "SKILL.md"), path.join(cursorRoot, "skills", "redhand", "SKILL.md"));
    const rulesSrc = path.join(pkgRoot, "rules", "AGENTS.md");
    const ruleDest = path.join(cursorRoot, "rules", "redhand.mdc");
    if (fs.existsSync(rulesSrc)) {
        const body = fs.readFileSync(rulesSrc, "utf8");
        const mdc = [
            "---",
            "description: Redhand anti-cheat and verification rules for coding agents",
            "alwaysApply: true",
            "---",
            "",
            body,
        ].join("\n");
        fs.mkdirSync(path.dirname(ruleDest), { recursive: true });
        fs.writeFileSync(ruleDest, mdc, "utf8");
    }
    const hooksPath = path.join(cursorRoot, "hooks.json");
    const hooksFile = readJsonSafe(hooksPath);
    if (typeof hooksFile.version !== "number") {
        hooksFile.version = 1;
    }
    const cursorHooks = (hooksFile.hooks && typeof hooksFile.hooks === "object"
        ? hooksFile.hooks
        : {});
    const cursorCmd = `${cli.shellCmd} hook --platform cursor`;
    const sessionStartList = Array.isArray(cursorHooks.sessionStart) ? cursorHooks.sessionStart : [];
    if (!JSON.stringify(sessionStartList).includes("redhand")) {
        sessionStartList.push({ command: cursorCmd, timeout: 10 });
    }
    cursorHooks.sessionStart = sessionStartList;
    const beforeShellList = Array.isArray(cursorHooks.beforeShellExecution)
        ? cursorHooks.beforeShellExecution
        : [];
    if (!JSON.stringify(beforeShellList).includes("redhand")) {
        beforeShellList.push({ command: cursorCmd, timeout: 10, failClosed: true });
    }
    cursorHooks.beforeShellExecution = beforeShellList;
    const afterEditList = Array.isArray(cursorHooks.afterFileEdit) ? cursorHooks.afterFileEdit : [];
    if (!JSON.stringify(afterEditList).includes("redhand")) {
        afterEditList.push({ command: cursorCmd, timeout: 10 });
    }
    cursorHooks.afterFileEdit = afterEditList;
    const stopList = Array.isArray(cursorHooks.stop) ? cursorHooks.stop : [];
    if (!JSON.stringify(stopList).includes("redhand")) {
        stopList.push({ command: cursorCmd, timeout: 30, loop_limit: 3 });
    }
    cursorHooks.stop = stopList;
    hooksFile.hooks = cursorHooks;
    writeJson(hooksPath, hooksFile);
    const mcpPath = path.join(cursorRoot, "mcp.json");
    const mcp = readJsonSafe(mcpPath);
    const servers = (mcp.mcpServers && typeof mcp.mcpServers === "object"
        ? mcp.mcpServers
        : {});
    servers.redhand = {
        command: cli.command,
        args: [...cli.argsPrefix, "mcp"],
    };
    mcp.mcpServers = servers;
    writeJson(mcpPath, mcp);
    return {
        target: "cursor",
        status: "installed",
        path: cursorRoot,
        note: "Configured .cursor/hooks.json, .cursor/skills/redhand/SKILL.md, .cursor/rules/redhand.mdc, and .cursor/mcp.json.",
    };
}
function installGitHook(cwd) {
    const gitDir = path.join(cwd, ".git");
    const hookPath = path.join(gitDir, "hooks", "pre-commit");
    if (!fs.existsSync(gitDir)) {
        return {
            target: "git",
            status: "skipped",
            path: hookPath,
            note: "No .git directory found (redhand still works via snapshot/scan mode).",
        };
    }
    const cli = getCliCommand();
    const snippet = `\n# redhand-pre-commit\n${cli.shellCmd} check --mode git\n`;
    fs.mkdirSync(path.dirname(hookPath), { recursive: true });
    if (fs.existsSync(hookPath)) {
        const existing = fs.readFileSync(hookPath, "utf8");
        if (!existing.includes("redhand-pre-commit")) {
            fs.writeFileSync(hookPath, `${existing.trimEnd()}\n${snippet}`, "utf8");
        }
    }
    else {
        fs.writeFileSync(hookPath, `#!/bin/sh\nset -e\n${snippet}`, "utf8");
    }
    if (process.platform !== "win32") {
        fs.chmodSync(hookPath, 0o755);
    }
    return { target: "git", status: "installed", path: hookPath };
}
export function runInstall(options) {
    const targets = options.target === "all"
        ? ["antigravity", "claude", "codex", "cursor", "git"]
        : [options.target];
    const actions = [];
    for (const t of targets) {
        switch (t) {
            case "antigravity":
                actions.push(installAntigravity(options.cwd, options.scope));
                break;
            case "claude":
                actions.push(installClaude(options.cwd, options.scope));
                break;
            case "codex":
                actions.push(installCodex(options.cwd, options.scope));
                break;
            case "cursor":
                actions.push(installCursor(options.cwd, options.scope));
                break;
            case "git":
                actions.push(installGitHook(options.cwd));
                break;
        }
    }
    return actions;
}
