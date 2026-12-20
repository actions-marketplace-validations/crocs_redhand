import { lastActivity } from "../hooks/report.js";
import { detectGitRoot } from "../engine/workspace.js";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { packageRoot, version } from "../package.js";
function read(file) {
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error(`Refusing to overwrite a symbolic link at ${file}`);
    }
    if (!fs.existsSync(file))
        return null;
    return fs.readFileSync(file, "utf8");
}
function object(value, file) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error(`Expected a JSON object in ${file}. No changes written.`);
    }
    return value;
}
function parse(data, file) {
    if (data === null)
        return {};
    let value;
    try {
        value = JSON.parse(data.replace(/^\uFEFF/, ""));
    }
    catch {
        throw new Error(`Cannot parse ${file}. Use valid JSON without comments. No changes written.`);
    }
    return object(value, file);
}
function getCli() {
    const entry = path.join(packageRoot, "dist", "cli.js");
    // The npx cache can move or be pruned. Keep generated project hooks portable.
    if (packageRoot.split(path.sep).includes("_npx") || !fs.existsSync(entry)) {
        const spec = `redhand@${version}`;
        return { shell: `npx -y ${spec}`, command: "npx", args: ["-y", spec] };
    }
    const posix = entry.replace(/\\/g, "/");
    const shell = `node "${posix.replace(/["$`]/g, "\\$&")}"`;
    return { shell, command: "node", args: [entry] };
}
function targets(options) {
    if (options.target !== "all")
        return [options.target];
    const result = ["antigravity", "claude", "codex", "cursor"];
    if (options.scope === "project")
        result.push("git");
    return result;
}
function rootFor(base, global, target) {
    if (target === "antigravity") {
        return path.join(base, global ? ".gemini/config" : ".agents", "plugins", "redhand");
    }
    return path.join(base, `.${target}`);
}
function expectedHooks(target, command) {
    if (target === "cursor") {
        return {
            sessionStart: { command, timeout: 10 },
            beforeShellExecution: { command, timeout: 10, failClosed: !command.endsWith("--observe") },
            afterFileEdit: { command, timeout: 10 },
            stop: { command, timeout: 30, loop_limit: 3 },
        };
    }
    const ag = target === "antigravity";
    const hook = { type: "command", command };
    const matcher = ag
        ? "run_command|edit_file|write_file|write_to_file|replace_file_content|multi_replace_file_content"
        : target === "codex" ? "Bash|apply_patch|Edit|Write" : "Bash|Edit|Write|MultiEdit|NotebookEdit";
    return {
        SessionStart: ag ? { ...hook, timeout: 10 } : { hooks: [hook] },
        PreToolUse: { matcher, hooks: [ag ? { ...hook, timeout: 15 } : hook] },
        ...(ag ? {} : { PostToolUse: { matcher: "Bash", hooks: [hook] } }),
        ...(target === "claude" ? { PostToolUseFailure: { matcher: "Bash", hooks: [hook] } } : {}),
        ...(target === "codex" ? { Interrupt: { hooks: [hook] } } : {}),
        Stop: ag ? { ...hook, timeout: 30 } : { hooks: [hook] },
    };
}
function ownedCommand(value, target) {
    if (typeof value !== "string")
        return false;
    const [prefix, suffix] = value.split(" hook --platform ");
    return Boolean(prefix && (suffix === target || suffix === `${target} --observe`) &&
        (/^npx (?:-y |--yes )?redhand(?:@[\w.-]+)?$/.test(prefix) ||
            /^node ".*[\\/]dist[\\/]cli\.js"$/.test(prefix) || prefix === "node ./dist/cli.js"));
}
function editHooks(doc, target, file, command, remove) {
    const key = target === "antigravity" ? "redhand-guard" : "hooks";
    const hooks = doc[key] === undefined ? {} : object(doc[key], file);
    const hadHooks = Object.keys(hooks).length > 0;
    if (target === "cursor" && !remove)
        doc.version ??= 1;
    for (const [event, wanted] of Object.entries(expectedHooks(target, command))) {
        const list = hooks[event] === undefined ? [] : hooks[event];
        if (!Array.isArray(list))
            throw new Error(`Expected an array for ${event} in ${file}. No changes written.`);
        const keep = [];
        for (const item of list) {
            const entry = object(item, file);
            if (ownedCommand(entry.command, target))
                continue;
            if (entry.hooks !== undefined && !Array.isArray(entry.hooks)) {
                throw new Error(`Expected a hooks array for ${event} in ${file}. No changes written.`);
            }
            if (Array.isArray(entry.hooks)) {
                const other = entry.hooks.filter((h) => !ownedCommand(h?.command, target));
                if (other.length !== entry.hooks.length) {
                    if (other.length)
                        keep.push({ ...entry, hooks: other });
                    continue;
                }
            }
            keep.push(item);
        }
        if (!remove)
            keep.push(wanted);
        if (keep.length)
            hooks[event] = keep;
        else if (list.length)
            delete hooks[event];
    }
    if (Object.keys(hooks).length)
        doc[key] = hooks;
    else if (hadHooks)
        delete doc[key];
}
function editMcp(doc, file, remove) {
    const servers = doc.mcpServers === undefined ? {} : object(doc.mcpServers, file);
    const existing = servers.redhand;
    if (remove && existing === undefined)
        return;
    if (existing !== undefined) {
        const item = object(existing, file);
        const args = item.args;
        if (!Array.isArray(args) || args.at(-1) !== "mcp" || !((item.command === "node" && /[\\/]dist[\\/]cli\.js$/.test(String(args[0]))) ||
            (item.command === "npx" && args.some(a => /^redhand(@[\w.-]+)?$/.test(String(a))))))
            throw new Error(`Unrecognized MCP server named redhand in ${file}. No changes written.`);
    }
    const cli = getCli();
    if (remove)
        delete servers.redhand;
    else
        servers.redhand = { ...existing, command: cli.command, args: [...cli.args, "mcp"] };
    if (Object.keys(servers).length)
        doc.mcpServers = servers;
    else
        delete doc.mcpServers;
}
function planGit(base, options, edits) {
    if (options.scope === "global" || !fs.existsSync(path.join(base, ".git")))
        return "No project Git directory.";
    const hookDir = path.join(base, ".git", "hooks");
    const file = path.join(hookDir, "pre-commit");
    const effective = execFileSync("git", ["rev-parse", "--git-path", "hooks/pre-commit"], {
        cwd: base, encoding: "utf8",
    }).trim();
    if (path.resolve(base, effective) !== file)
        return "Custom Git hooks path. Manage Redhand in your hook runner.";
    const before = read(file);
    const marker = "# redhand-pre-commit";
    const block = /^# redhand-pre-commit\r?\n(?:node "[^\n]+"|npx -y redhand(?:@[\w.-]+)?) check --mode git(?: --staged)?(?: --observe)?(?: \|\| (?:exit \$\?|:))?\r?\n(?:# end redhand-pre-commit\r?\n)?/gm;
    let body = (before ?? "#!/bin/sh\n").replace(block, "");
    if (body.includes(marker))
        throw new Error(`Unrecognized Redhand hook in ${file}. No changes written.`);
    if (options.uninstall) {
        if (!before || body === before)
            return "No managed Git hook found.";
        if (/^#!\/bin\/sh\s*(?:set -e\s*)?$/.test(body))
            body = "";
    }
    else {
        if (!/^#![^\n]*\b(?:ba|z|da)?sh(?:\s|$)/.test(body)) {
            return "Existing pre-commit hook uses a different interpreter. Add Redhand manually.";
        }
        const shell = getCli().shell;
        const check = `${shell} check --mode git --staged${options.observe ? " --observe || :" : " || exit $?"}`;
        const end = body.indexOf("\n") < 0 ? body.length : body.indexOf("\n");
        body = `${body.slice(0, end)}\n${marker}\n${check}\n# end redhand-pre-commit\n${body.slice(end + 1)}`;
    }
    if (before !== body)
        edits.push({ file, before, after: body || null, executable: true });
    return undefined;
}
function planTarget(options, target) {
    const global = options.scope === "global";
    const base = global ? os.homedir() : path.resolve(options.cwd);
    const root = rootFor(base, global, target);
    const edits = [];
    const remove = Boolean(options.uninstall);
    const action = { target, status: "skipped", path: root };
    const cli = getCli();
    const command = `${cli.shell} hook --platform ${target}${options.observe ? " --observe" : ""}`;
    function json(file, edit) {
        const before = read(file);
        const doc = parse(before, file);
        const original = JSON.stringify(doc);
        edit(doc);
        const updated = JSON.stringify(doc);
        if (updated === original)
            return;
        const empty = updated === "{}" || (target === "cursor" && updated === '{"version":1}');
        const after = remove && empty ? null : `${JSON.stringify(doc, null, 2)}\n`;
        edits.push({ file, before, after });
    }
    function manage(file, desired, signature, deleting = remove) {
        const before = read(file);
        if (before !== null && !signature.test(before)) {
            if (deleting)
                return;
            throw new Error(`Unrecognized file at ${file}. No changes written.`);
        }
        const after = deleting ? null : desired;
        if (before !== after)
            edits.push({ file, before, after });
    }
    const asset = (rel) => fs.readFileSync(path.join(packageRoot, rel), "utf8");
    if (target === "git") {
        action.note = planGit(base, options, edits);
    }
    else {
        const filename = target === "claude" ? "settings.json" : "hooks.json";
        const hooksPath = path.join(root, filename);
        json(hooksPath, (doc) => editHooks(doc, target, hooksPath, command, remove));
        const skill = "skills/redhand/SKILL.md";
        const skillRoot = target === "codex" ? path.join(base, ".agents") : root;
        const signature = /^---\r?\nname: redhand\r?\n[\s\S]*?\n# Redhand(?: Verification Workflow)?\r?\n/;
        manage(path.join(skillRoot, skill), asset(skill), signature);
        if (target === "codex") {
            // Migrate the old install path without creating duplicate skill entries.
            manage(path.join(root, skill), "", signature, true);
            if (!remove)
                action.note = "Review and trust the hooks in Codex using /hooks.";
        }
        if (target === "cursor" || target === "antigravity") {
            const mcp = path.join(root, target === "cursor" ? "mcp.json" : "mcp_config.json");
            json(mcp, (doc) => editMcp(doc, mcp, remove));
            const rules = asset("rules/AGENTS.md");
            if (target === "cursor") {
                const body = "---\ndescription: Redhand integrity checks for coding agents\nalwaysApply: true\n---\n\n";
                manage(path.join(root, "rules/redhand.mdc"), body + rules, /^---\r?\ndescription: Redhand /);
            }
            else {
                manage(path.join(root, "rules/AGENTS.md"), rules, /^# Redhand Integrity Rules/);
                const plugin = path.join(root, "plugin.json");
                const manifest = read(plugin);
                if (manifest !== null && parse(manifest, plugin).name !== "redhand") {
                    throw new Error(`Unrecognized plugin at ${plugin}. No changes written.`);
                }
                manage(plugin, asset("plugin.json"), /"name"\s*:\s*"redhand"/);
                const file = path.join(root, "assets/logo.jpg");
                const logo = fs.readFileSync(path.join(packageRoot, "assets/logo.jpg"), "base64");
                if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink())
                    throw new Error(`Symbolic link at ${file}`);
                const before = fs.existsSync(file) ? fs.readFileSync(file, "base64") : null;
                if (remove ? before === logo : before === null) {
                    edits.push({ file, before, after: remove ? null : logo, binary: true });
                }
            }
        }
    }
    if (edits.length) {
        action.status = options.dryRun ? "planned" : remove ? "uninstalled" : "installed";
        const paths = edits.map(e => `${!e.after ? "remove" : e.before === null ? "create" : "update"} ${e.file}`);
        action.note = [...paths, action.note].filter(Boolean).join("\n     ");
    }
    else
        action.note ??= remove ? "No managed entries found." : "Already configured.";
    return { action, edits };
}
function write(edit, content) {
    if (content === null) {
        fs.rmSync(edit.file, { force: true });
        return;
    }
    fs.mkdirSync(path.dirname(edit.file), { recursive: true });
    const temp = `${edit.file}.redhand-${crypto.randomUUID()}`;
    const mode = edit.executable ? 0o755 : (fs.statSync(edit.file, { throwIfNoEntry: false })?.mode ?? 0o600);
    try {
        fs.writeFileSync(temp, content, { encoding: edit.binary ? "base64" : "utf8", flag: "wx", mode });
        fs.renameSync(temp, edit.file);
    }
    finally {
        fs.rmSync(temp, { force: true });
    }
}
export function runInstall(options) {
    // Complete all parsing and conflict checks before touching a single target.
    const plans = targets(options).map((t) => planTarget(options, t));
    const actions = plans.map((p) => p.action);
    if (options.dryRun)
        return actions;
    const changes = plans.flatMap(p => p.edits);
    const originals = changes.filter(e => e.before !== null);
    if (originals.length) {
        const backupRoot = process.env.REDHAND_BACKUP_DIR || path.join(os.homedir(), ".redhand", "backups");
        const dir = path.join(backupRoot, `${Date.now()}-${crypto.randomUUID()}`);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const manifest = originals.map((edit, i) => {
            const name = `${i}-${path.basename(edit.file)}`;
            fs.writeFileSync(path.join(dir, name), edit.before, {
                encoding: edit.binary ? "base64" : "utf8", mode: 0o600,
            });
            return { name, original: edit.file };
        });
        fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2), { mode: 0o600 });
        actions[0].note = [actions[0].note, `Backup: ${dir}`].filter(Boolean).join("\n     ");
    }
    const written = [];
    try {
        for (const change of changes) {
            write(change, change.after);
            written.push(change);
        }
    }
    catch (err) {
        for (const change of written.reverse())
            write(change, change.before);
        throw err;
    }
    return actions;
}
export function doctor(options) {
    const base = options.scope === "global" ? os.homedir() : path.resolve(options.cwd);
    const diagnostics = targets(options).map((target) => {
        const root = rootFor(base, options.scope === "global", target);
        const file = path.join(root, target === "git" ? "hooks/pre-commit" :
            target === "claude" ? "settings.json" : "hooks.json");
        try {
            const raw = read(file);
            if (!raw)
                return { target, status: "missing", file };
            const missing = planTarget({ ...options, uninstall: true }, target);
            if (!missing.edits.some(e => e.file === file))
                return { target, status: "missing", file };
            const observe = raw.includes(target === "git" ? "--staged --observe" : `hook --platform ${target} --observe`);
            const plan = planTarget({ ...options, observe, uninstall: false }, target);
            const pending = plan.edits.map(e => e.file);
            return {
                target, file, status: pending.length ? "needs-update" : "configured",
                mode: observe ? "observe" : "enforce", pending,
            };
        }
        catch (err) {
            return { target, file, status: "invalid", reason: err.message };
        }
    });
    const workspace = detectGitRoot(options.cwd) ?? options.cwd;
    return {
        version, scope: options.scope,
        diagnostics: diagnostics.map(d => ({
            ...d, lastEvent: d.target === "git" ? undefined : lastActivity(workspace, d.target),
        })),
    };
}
