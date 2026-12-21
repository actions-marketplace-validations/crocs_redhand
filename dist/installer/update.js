import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { packageRoot, version } from "../package.js";
import { compareVersions, digest, downloadRelease, latestVersion, releaseDir, stable, stateDir } from "./releases.js";
import { doctor, planTarget } from "./setup.js";
import { bytes, rollback, saveAndApply } from "./transaction.js";
const marker = "portable.json";
function inventory(root, expected, revision) {
    const record = bytes(path.join(root, marker));
    if (!record)
        throw new Error("Missing Redhand portable manifest.");
    const info = JSON.parse(record.toString());
    if (info.version !== expected || (revision && info.revision !== revision) ||
        !info.files || !/^[a-f0-9]{40}$/.test(info.revision))
        throw new Error("Unexpected portable release identity.");
    for (const name of ["dist/cli.js", "skills/redhand/SKILL.md", "package.json", "rules/AGENTS.md", "plugin.json",
        "hooks.json", "hooks/claude-hooks.json", "hooks/codex-hooks.json", "hooks/cursor-hooks.json"]) {
        if (!Object.hasOwn(info.files, name))
            throw new Error(`Missing ${name} in portable release.`);
    }
    for (const [file, hash] of Object.entries(info.files)) {
        if (!/^(?:(?:dist|skills|rules|assets|hooks|\.agents|\.claude-plugin|\.codex-plugin)\/[\w./-]+|package\.json|plugin\.json|hooks\.json|README\.md|LICENSE)$/.test(file)
            || file.split("/").some(p => p === "." || p === ".." || !p))
            throw new Error("Invalid portable path.");
        const abs = path.join(root, file);
        const real = fs.realpathSync.native(abs);
        if (path.relative(fs.realpathSync.native(root), real).split(path.sep).join("/") !== file) {
            throw new Error(`Refusing a redirected portable path: ${file}`);
        }
        const data = bytes(abs);
        if (!data || digest(data) !== hash)
            throw new Error(`Changed or incomplete portable file: ${file}. Keep local edits or use a fresh ZIP.`);
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    if (pkg.name !== "redhand" || pkg.version !== expected)
        throw new Error("Wrong portable package.");
    return info;
}
function portableEdits(root, source, old, next) {
    const changes = [];
    for (const name of new Set([...Object.keys(old.files), ...Object.keys(next.files), marker])) {
        const file = path.join(root, name);
        const before = bytes(file);
        if (before && name !== marker && !Object.hasOwn(old.files, name)) {
            throw new Error(`Local file would be replaced: ${file}`);
        }
        const after = name === marker || Object.hasOwn(next.files, name) ? bytes(path.join(source, name)) : null;
        if (before && after && before.equals(after))
            continue;
        changes.push({
            file, binary: true, before: before?.toString("base64") ?? null, after: after?.toString("base64") ?? null,
        });
    }
    return changes;
}
function method(root) {
    const parts = root.split(path.sep);
    if (parts.includes("_npx"))
        return "npx";
    if (parts.includes("node_modules"))
        return "npm";
    if (parts.includes("plugins") && parts.includes("cache"))
        return "plugin";
    if (fs.existsSync(path.join(root, ".git")))
        return "checkout";
    if (path.dirname(root) === path.dirname(releaseDir(version)))
        return "managed";
    return fs.existsSync(path.join(root, marker)) ? "portable" : "local";
}
function manualOptions(options) {
    const base = options.scope === "global" ? os.homedir() : options.cwd;
    const hints = [];
    for (const folder of [".agents", ".claude", ".cursor", ".codex", ".gemini/config"]) {
        const file = path.join(base, folder, "skills", "redhand", "SKILL.md");
        if (!fs.existsSync(file))
            continue;
        hints.push(`Standalone skill at ${file}. For a GitHub CLI install use gh skill update redhand. For a manual install replace it from redhand-skill.zip.`);
    }
    if (!hints.length)
        hints.push("Native plugins use claude plugin update redhand@crocs or codex plugin marketplace upgrade crocs.");
    return hints;
}
const upstream = { root: packageRoot, current: version, latest: latestVersion, download: downloadRelease };
export async function update(options, source = upstream) {
    if (options.rollback)
        return options.dryRun ? rollback(options) : locked(() => rollback(options));
    options = { ...options, cwd: fs.realpathSync.native(options.cwd) };
    const root = fs.realpathSync.native(source.root);
    const channel = method(root);
    const portable = channel === "portable";
    const diagnostics = doctor(options).diagnostics;
    const invalid = diagnostics.find(d => d.status === "invalid" || d.channel === "mixed");
    if (invalid)
        throw new Error(`Check the existing ${invalid.target} configuration first. ${invalid.reason ?? "Mixed Redhand commands."}`);
    const installed = diagnostics.filter(d => d.mode !== undefined);
    const base = { channel, current: source.current, scope: options.scope };
    if (channel === "plugin" || (!installed.length && !portable)) {
        const hints = manualOptions(options);
        if (channel === "checkout")
            hints.push("This checkout is unchanged. Update its Git revision or run the latest portable ZIP.");
        if (channel === "npm" || channel === "npx")
            hints.push("Use your package manager for the CLI, or download the portable ZIP from GitHub.");
        return { ...base, status: "external", hints };
    }
    const latest = await source.latest();
    if (!stable.test(latest))
        throw new Error("Unrecognized release.");
    const engineChange = compareVersions(latest, source.current);
    if (engineChange < 0 || installed.some(d => d.installed && compareVersions(latest, d.installed) < 0)) {
        throw new Error("Refusing a downgrade. Use update --rollback for the last saved update.");
    }
    const destination = portable ? root : releaseDir(latest);
    const targets = installed.map(d => ({ target: d.target, mode: d.mode, channel: d.channel, installed: d.installed }));
    const info = { ...base, latest, targets, destination };
    const refresh = installed.some(d => d.status === "needs-update" || d.installed !== latest);
    if (!refresh && (!portable || !engineChange))
        return { ...info, status: "current" };
    if (options.dryRun)
        return { ...info, status: "preview" };
    return locked(async () => {
        const home = stateDir();
        const stage = fs.mkdtempSync(path.join(home, "download-"));
        try {
            const sha = await source.download(latest, stage);
            const extracted = path.join(stage, "redhand");
            const next = inventory(extracted, latest, sha);
            const changes = portable ? portableEdits(root, extracted, inventory(root, source.current), next) : [];
            const runtime = { source: extracted, destination };
            // Installation state can change while the archive is in transit.
            const fresh = doctor(options).diagnostics;
            for (const d of installed) {
                const now = fresh.find(item => item.target === d.target);
                if (!now || now.mode !== d.mode || now.channel !== d.channel || now.installed !== d.installed) {
                    throw new Error(`The ${d.target} installation changed during download. Preview the update again.`);
                }
                const plan = planTarget({ ...options, observe: d.mode === "observe" }, d.target, runtime);
                if (plan.action.status === "skipped" && !plan.action.note?.includes("Already configured")) {
                    throw new Error(`Cannot refresh ${d.target}. ${plan.action.note}`);
                }
                changes.push(...plan.edits);
            }
            // Never mutate package manager caches, plugin stores or Git checkouts.
            // Side-by-side engines can remain in use by other workspaces after a rollback.
            if (!portable) {
                fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
                if (fs.existsSync(destination)) {
                    inventory(destination, latest, sha);
                    if (!bytes(path.join(destination, marker)).equals(bytes(path.join(extracted, marker)))) {
                        throw new Error("Existing engine differs from the verified release.");
                    }
                }
                else {
                    fs.renameSync(extracted, destination);
                }
            }
            if (!changes.length)
                return { ...info, status: "current" };
            const backup = saveAndApply(options, latest, changes);
            return { ...info, status: "updated", backup, files: changes.map(e => e.file) };
        }
        finally {
            if (path.dirname(stage) === home && path.basename(stage).startsWith("download-")) {
                fs.rmSync(stage, { recursive: true, force: true });
            }
        }
    });
}
async function locked(operation) {
    const home = stateDir();
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    const lock = path.join(home, "update.lock");
    try {
        fs.writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
    }
    catch (error) {
        if (error.code !== "EEXIST")
            throw error;
        const pid = Number(fs.readFileSync(lock, "utf8"));
        if (Number.isSafeInteger(pid) && pid > 0) {
            try {
                process.kill(pid, 0); // Existence check only.
                throw new Error("A Redhand update is already running.");
            }
            catch (e) {
                if (e.code !== "ESRCH")
                    throw e;
            }
        }
        if (Date.now() - fs.statSync(lock).mtimeMs < 30000)
            throw new Error("Update lock is busy. Try again shortly.");
        fs.unlinkSync(lock);
        fs.writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
    }
    try {
        return await operation();
    }
    finally {
        fs.rmSync(lock, { force: true });
    }
}
