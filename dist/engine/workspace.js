import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isIgnoredPath, normalizePosix } from "../config.js";
import { diffLines, splitLines } from "./diff.js";
const BINARY_EXTENSIONS = new Set([
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".ico",
    ".bmp",
    ".svg",
    ".pdf",
    ".zip",
    ".tar",
    ".gz",
    ".7z",
    ".rar",
    ".exe",
    ".dll",
    ".so",
    ".dylib",
    ".wasm",
    ".bin",
    ".mp3",
    ".mp4",
    ".wav",
    ".mov",
    ".avi",
    ".ttf",
    ".otf",
    ".woff",
    ".woff2",
    ".db",
    ".sqlite",
    ".sqlite3",
]);
export function detectLanguage(relPath) {
    const ext = path.extname(relPath).toLowerCase();
    switch (ext) {
        case ".ts":
        case ".tsx":
        case ".mts":
        case ".cts":
            return "ts";
        case ".js":
        case ".jsx":
        case ".mjs":
        case ".cjs":
            return "js";
        case ".py":
        case ".pyi":
            return "py";
        case ".go":
            return "go";
        case ".rs":
            return "rs";
        case ".json":
        case ".jsonc":
            return "json";
        case ".toml":
            return "toml";
        default:
            return "other";
    }
}
export function isTestFile(relPath) {
    const norm = normalizePosix(relPath).toLowerCase();
    const base = path.basename(norm);
    if (/(^|\/)(__tests__|tests|test|spec|specs)\//.test(norm) ||
        /\.(test|spec)\.[cm]?[jt]sx?$/.test(base) ||
        /^test_.*\.py$/.test(base) ||
        /_test\.py$/.test(base) ||
        /_test\.go$/.test(base) ||
        /_test\.rs$/.test(base)) {
        return true;
    }
    return false;
}
export function isTextReadable(absPath, maxBytes) {
    const ext = path.extname(absPath).toLowerCase();
    if (BINARY_EXTENSIONS.has(ext))
        return false;
    let stat;
    try {
        stat = fs.statSync(absPath);
    }
    catch {
        return false;
    }
    if (!stat.isFile() || stat.size > maxBytes)
        return false;
    try {
        const fd = fs.openSync(absPath, "r");
        const probe = Buffer.alloc(Math.min(stat.size, 512));
        fs.readSync(fd, probe, 0, probe.length, 0);
        fs.closeSync(fd);
        return !probe.includes(0);
    }
    catch {
        return false;
    }
}
export function detectGitRoot(cwd) {
    try {
        const out = execFileSync("git", ["rev-parse", "--show-toplevel"], {
            cwd,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 3000,
        }).trim();
        return out ? path.resolve(out) : null;
    }
    catch {
        return null;
    }
}
function git(root, args, timeout = 10000) {
    try {
        return execFileSync("git", args, {
            cwd: root,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout,
            maxBuffer: 32 * 1024 * 1024,
        });
    }
    catch (err) {
        const detail = err.stderr?.trim() || err.message;
        throw new Error(`git ${args[0]} failed in ${root}: ${detail}`, { cause: err });
    }
}
// null is a real baseline (unborn HEAD). A missing explicit base must never pass as an empty diff.
function resolveCommit(root, baseRef) {
    const ref = baseRef ?? "HEAD";
    try {
        return git(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]).trim();
    }
    catch (err) {
        if (baseRef === undefined && err.cause?.status === 1) {
            const branch = git(root, ["symbolic-ref", "-q", "HEAD"]).trim();
            if (branch.startsWith("refs/heads/") && !git(root, ["for-each-ref", "--count=1", branch]).trim()) {
                return null;
            }
        }
        throw new Error(`Cannot resolve Git base '${ref}'. Fetch the ref and its history before checking.`, { cause: err });
    }
}
function readUtf8Safe(absPath, maxBytes) {
    if (!isTextReadable(absPath, maxBytes))
        return null;
    try {
        return fs.readFileSync(absPath, "utf8");
    }
    catch {
        return null;
    }
}
// Git reports unstaged moves as delete + untracked. Only pair identical test contents
// in that case. Tracked moves can be paired even after edits using Git's similarity data.
function pairTestMoves(changes, moves) {
    const deletions = new Map();
    const byText = new Map();
    for (const ch of changes) {
        if (!ch.isTest || ch.status !== "deleted" || !ch.before)
            continue;
        deletions.set(ch.path, ch);
        const key = ch.before.replace(/\r\n/g, "\n");
        const matches = byText.get(key) ?? [];
        matches.push(ch);
        byText.set(key, matches);
    }
    if (!deletions.size)
        return changes;
    const paired = new Set();
    function pair(old, next) {
        paired.add(old);
        const { added, removed } = diffLines(old.before, next.after);
        next.status = "modified";
        next.before = old.before;
        next.addedLines = added;
        next.removedLines = removed;
    }
    const additions = changes.filter((ch) => ch.isTest && ch.status === "added");
    for (const next of additions) {
        const old = deletions.get(moves.get(next.path) ?? "");
        if (old && !paired.has(old) && old.language === next.language)
            pair(old, next);
    }
    for (const next of additions) {
        if (next.status !== "added")
            continue;
        const old = byText.get(next.after.replace(/\r\n/g, "\n"))?.find((ch) => !paired.has(ch) && ch.language === next.language);
        if (old)
            pair(old, next);
    }
    return changes.filter((ch) => !paired.has(ch));
}
function changesSince(root, config, commit, options) {
    const touched = new Map();
    const moves = new Map();
    const cached = options.staged ? ["--cached"] : [];
    if (commit) {
        const fields = git(root, [
            "diff", "--name-status", "-z", "--find-renames", ...cached, commit, "--",
        ]).split("\0");
        for (let i = 0; i < fields.length - 1;) {
            const code = fields[i++];
            const rel = fields[i++];
            if (code.startsWith("R")) {
                const next = fields[i++];
                moves.set(next, rel);
                touched.set(rel, "deleted");
                touched.set(next, "added");
            }
            else {
                touched.set(rel, code === "D" ? "deleted" : code === "A" ? "added" : "modified");
            }
        }
    }
    else {
        for (const rel of git(root, ["ls-files", "-z", "--cached"]).split("\0")) {
            if (rel)
                touched.set(rel, "added");
        }
    }
    if (options.untracked && !options.staged) {
        for (const rel of git(root, ["ls-files", "-z", "--others", "--exclude-standard"]).split("\0")) {
            if (rel)
                touched.set(rel, touched.get(rel) === "deleted" ? "modified" : "added");
        }
    }
    // A dirty file may now equal the base commit, or an untracked file may have vanished.
    for (const rel of Object.keys(options.dirtyBefore ?? {})) {
        if (!touched.has(rel)) {
            touched.set(rel, fs.existsSync(path.resolve(root, rel)) ? "modified" : "deleted");
        }
    }
    const changes = [];
    for (const [rel, status] of touched) {
        if (isIgnoredPath(rel, config.ignore) || BINARY_EXTENSIONS.has(path.extname(rel).toLowerCase()))
            continue;
        const absPath = path.resolve(root, rel);
        const prev = options.dirtyBefore && Object.hasOwn(options.dirtyBefore, rel)
            ? options.dirtyBefore[rel] : undefined;
        const deleted = status === "deleted";
        const before = prev
            ? (prev.status === "deleted" ? undefined : prev.content)
            : commit && status !== "added" ? git(root, ["show", `${commit}:${rel}`]) : undefined;
        if (deleted && before === undefined)
            continue;
        const after = deleted ? "" : options.staged
            ? git(root, ["show", `:${rel}`])
            : readUtf8Safe(absPath, config.maxFileSizeBytes);
        if (after === null || after.includes("\0") || before?.includes("\0"))
            continue;
        if (options.staged && Buffer.byteLength(after) > config.maxFileSizeBytes)
            continue;
        if (!deleted && before === after)
            continue;
        const { added, removed } = diffLines(before ?? "", after);
        changes.push({
            path: rel, absPath,
            status: deleted ? "deleted" : before === undefined ? "added" : "modified",
            language: detectLanguage(rel), isTest: isTestFile(rel),
            before, after, addedLines: added, removedLines: removed,
        });
    }
    return options.capturing ? changes : pairTestMoves(changes, moves);
}
export function collectGitChanges(root, config, baseRef, staged = false) {
    return changesSince(root, config, resolveCommit(root, baseRef), {
        untracked: baseRef === undefined, staged,
    });
}
function getGitBaselinePath(root, sessionId = "default") {
    const baseDir = process.env.PLUGIN_DATA
        ? path.join(process.env.PLUGIN_DATA, "git-baselines")
        : path.join(os.tmpdir(), "redhand-git-baselines");
    const key = crypto
        .createHash("sha256")
        .update(`${path.resolve(root).toLowerCase()}::${sessionId}`)
        .digest("hex")
        .slice(0, 16);
    return path.join(baseDir, `${key}.json`);
}
export function readGitSessionBaseline(root, sessionId = "default") {
    const p = getGitBaselinePath(root, sessionId);
    if (!fs.existsSync(p))
        return null;
    try {
        const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
        if (parsed && typeof parsed.dirtyBefore === "object")
            return parsed;
    }
    catch {
        return null;
    }
    return null;
}
export function captureGitSessionBaseline(gitRoot, config, sessionId = "default", mutated = false) {
    const head = resolveCommit(gitRoot);
    const currentDirty = changesSince(gitRoot, config, head, { untracked: true, capturing: true });
    const dirtyBefore = Object.create(null);
    for (const ch of currentDirty) {
        if (ch.status === "added" || ch.status === "modified" || ch.status === "deleted") {
            dirtyBefore[ch.path] = { status: ch.status, content: ch.after };
        }
    }
    const store = {
        head,
        config,
        root: path.resolve(gitRoot),
        mutated,
        capturedAt: Date.now(),
        dirtyBefore,
    };
    const p = getGitBaselinePath(gitRoot, sessionId);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(store), { mode: 0o600 });
}
export function markGitSessionMutated(gitRoot, config, sessionId = "default") {
    const existing = readGitSessionBaseline(gitRoot, sessionId);
    if (!existing) {
        captureGitSessionBaseline(gitRoot, config, sessionId, true);
        return;
    }
    if (!existing.mutated) {
        existing.mutated = true;
        const p = getGitBaselinePath(gitRoot, sessionId);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, JSON.stringify(existing), "utf8");
    }
}
export function clearGitSessionBaseline(gitRoot, sessionId = "default") {
    const p = getGitBaselinePath(gitRoot, sessionId);
    if (fs.existsSync(p)) {
        fs.rmSync(p, { force: true });
    }
}
export function collectGitSessionChanges(gitRoot, config, sessionId = "default") {
    const baseline = readGitSessionBaseline(gitRoot, sessionId);
    if (!baseline)
        return collectGitChanges(gitRoot, config);
    const base = baseline.head === undefined ? resolveCommit(gitRoot) : baseline.head;
    return changesSince(gitRoot, config, base, {
        dirtyBefore: baseline.dirtyBefore,
        untracked: true,
    });
}
function getSnapshotStorePath(root, sessionId) {
    const baseDir = process.env.PLUGIN_DATA
        ? path.join(process.env.PLUGIN_DATA, "snapshots")
        : path.join(os.tmpdir(), "redhand-snapshots");
    const key = crypto
        .createHash("sha256")
        .update(`${path.resolve(root).toLowerCase()}::${sessionId ?? "default"}`)
        .digest("hex")
        .slice(0, 16);
    return path.join(baseDir, `${key}.json`);
}
function readSnapshotStore(storePath, root) {
    try {
        const parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
        if (parsed && typeof parsed.files === "object")
            return parsed;
    }
    catch {
        return { root: path.resolve(root), files: {} };
    }
    return { root: path.resolve(root), files: {} };
}
export function recordFileSnapshot(root, targetPath, config, sessionId) {
    const absRoot = path.resolve(root);
    const absTarget = path.isAbsolute(targetPath)
        ? path.resolve(targetPath)
        : path.resolve(absRoot, targetPath);
    const rel = normalizePosix(path.relative(absRoot, absTarget));
    if (!rel || rel.startsWith("..") || isIgnoredPath(rel, config.ignore)) {
        return false;
    }
    const storePath = getSnapshotStorePath(absRoot, sessionId);
    const store = readSnapshotStore(storePath, absRoot);
    // Preserve the original baseline on repeated edits within the same turn/session.
    if (Object.hasOwn(store.files, rel)) {
        return false;
    }
    let existed = false;
    let content = "";
    if (fs.existsSync(absTarget)) {
        const text = readUtf8Safe(absTarget, config.maxFileSizeBytes);
        if (text === null)
            return false;
        existed = true;
        content = text;
    }
    store.files[rel] = { existed, content, capturedAt: Date.now() };
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    fs.writeFileSync(storePath, JSON.stringify(store), { mode: 0o600 });
    return true;
}
export function captureFolderBaseline(root, config, sessionId, keepOriginals = false) {
    const absRoot = path.resolve(root);
    const storePath = getSnapshotStorePath(absRoot, sessionId);
    const store = keepOriginals
        ? readSnapshotStore(storePath, absRoot) : { root: absRoot, files: {} };
    if (store.full)
        return Object.keys(store.files).length;
    store.full = true;
    const files = walkFiles(absRoot, config);
    for (const rel of files) {
        if (Object.hasOwn(store.files, rel))
            continue;
        const absPath = path.resolve(absRoot, rel);
        const content = readUtf8Safe(absPath, config.maxFileSizeBytes);
        if (content === null)
            continue;
        store.files[rel] = { existed: true, content, capturedAt: Date.now() };
    }
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    fs.writeFileSync(storePath, JSON.stringify(store), { mode: 0o600 });
    return Object.keys(store.files).length;
}
export function hasSnapshots(root, sessionId) {
    return fs.existsSync(getSnapshotStorePath(root, sessionId));
}
export function clearSnapshots(root, sessionId) {
    const storePath = getSnapshotStorePath(root, sessionId);
    if (fs.existsSync(storePath)) {
        fs.rmSync(storePath, { force: true });
    }
}
export function collectSnapshotChanges(root, config, sessionId) {
    const absRoot = path.resolve(root);
    const storePath = getSnapshotStorePath(absRoot, sessionId);
    if (!fs.existsSync(storePath))
        return [];
    const store = readSnapshotStore(storePath, absRoot);
    const changes = [];
    const seen = new Set();
    for (const [rel, entry] of Object.entries(store.files)) {
        if (isIgnoredPath(rel, config.ignore))
            continue;
        seen.add(rel);
        const absPath = path.resolve(absRoot, rel);
        const existsNow = fs.existsSync(absPath);
        if (!entry.existed && !existsNow)
            continue;
        if (entry.existed && !existsNow) {
            const removed = splitLines(entry.content).map((text, idx) => ({ line: idx + 1, text }));
            changes.push({
                path: rel,
                absPath,
                status: "deleted",
                language: detectLanguage(rel),
                isTest: isTestFile(rel),
                before: entry.content,
                after: "",
                addedLines: [],
                removedLines: removed,
            });
            continue;
        }
        const after = readUtf8Safe(absPath, config.maxFileSizeBytes);
        if (after === null)
            continue;
        if (!entry.existed) {
            changes.push({
                path: rel,
                absPath,
                status: "added",
                language: detectLanguage(rel),
                isTest: isTestFile(rel),
                after,
                addedLines: splitLines(after).map((text, idx) => ({ line: idx + 1, text })),
                removedLines: [],
            });
            continue;
        }
        if (entry.content === after)
            continue;
        const { added, removed } = diffLines(entry.content, after);
        changes.push({
            path: rel,
            absPath,
            status: "modified",
            language: detectLanguage(rel),
            isTest: isTestFile(rel),
            before: entry.content,
            after,
            addedLines: added,
            removedLines: removed,
        });
    }
    // If a full folder baseline existed, also pick up newly created files not in the original store.
    if (store.full) {
        for (const rel of walkFiles(absRoot, config)) {
            if (seen.has(rel))
                continue;
            const absPath = path.resolve(absRoot, rel);
            const after = readUtf8Safe(absPath, config.maxFileSizeBytes);
            if (after === null)
                continue;
            changes.push({
                path: rel,
                absPath,
                status: "added",
                language: detectLanguage(rel),
                isTest: isTestFile(rel),
                after,
                addedLines: splitLines(after).map((text, idx) => ({ line: idx + 1, text })),
                removedLines: [],
            });
        }
    }
    return pairTestMoves(changes, new Map());
}
export function walkFiles(root, config) {
    const results = [];
    const absRoot = path.resolve(root);
    function visit(dir) {
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const entry of entries) {
            if (entry.isSymbolicLink())
                continue;
            const full = path.join(dir, entry.name);
            const rel = normalizePosix(path.relative(absRoot, full));
            if (!rel || isIgnoredPath(rel, config.ignore))
                continue;
            if (entry.isDirectory()) {
                visit(full);
            }
            else if (entry.isFile()) {
                results.push(rel);
            }
        }
    }
    visit(absRoot);
    return results;
}
export function collectFullScan(root, config, onlyFiles) {
    const absRoot = path.resolve(root);
    const relFiles = onlyFiles && onlyFiles.length > 0
        ? onlyFiles.map((f) => normalizePosix(path.isAbsolute(f) ? path.relative(absRoot, f) : f))
        : walkFiles(absRoot, config);
    const changes = [];
    for (const rel of relFiles) {
        if (!rel || rel.startsWith("..") || isIgnoredPath(rel, config.ignore))
            continue;
        const absPath = path.resolve(absRoot, rel);
        const after = readUtf8Safe(absPath, config.maxFileSizeBytes);
        if (after === null)
            continue;
        changes.push({
            path: rel,
            absPath,
            status: "scanned",
            language: detectLanguage(rel),
            isTest: isTestFile(rel),
            after,
            addedLines: splitLines(after).map((text, idx) => ({ line: idx + 1, text })),
            removedLines: [],
        });
    }
    return changes;
}
export function resolveWorkspaceChanges(cwd, config, requestedMode = "auto", baseRef, sessionId, onlyFiles, gitSessionScoped = false, staged = false, gitRoot = requestedMode === "snapshot" ? null : detectGitRoot(cwd)) {
    const absCwd = path.resolve(cwd);
    if (baseRef !== undefined || staged) {
        if (onlyFiles?.length || requestedMode === "scan" || requestedMode === "snapshot") {
            throw new Error("A Git base or staged check requires Git mode and a directory, not a file list.");
        }
        requestedMode = "git";
    }
    if (onlyFiles?.length || requestedMode === "scan") {
        const root = gitRoot ?? absCwd;
        const files = onlyFiles?.length
            ? onlyFiles.map((f) => path.resolve(absCwd, f))
            : root !== absCwd ? walkFiles(absCwd, config).map((f) => path.resolve(absCwd, f)) : undefined;
        if (files?.length === 0)
            return { mode: "scan", root, changes: [] };
        return { mode: "scan", root, changes: collectFullScan(root, config, files) };
    }
    if (gitRoot) {
        const scoped = gitSessionScoped && baseRef === undefined && !staged;
        const changes = scoped
            ? collectGitSessionChanges(gitRoot, config, sessionId)
            : collectGitChanges(gitRoot, config, baseRef, staged);
        return { mode: "git", root: gitRoot, changes };
    }
    if (requestedMode === "git") {
        throw new Error(`Not inside a Git repository: ${absCwd}. Use --mode scan or snapshot.`);
    }
    if (hasSnapshots(absCwd, sessionId)) {
        return { mode: "snapshot", root: absCwd, changes: collectSnapshotChanges(absCwd, config, sessionId) };
    }
    if (requestedMode === "snapshot" || sessionId) {
        throw new Error("Snapshot not found. Capture a baseline before editing or use --mode scan.");
    }
    return { mode: "scan", root: absCwd, changes: collectFullScan(absCwd, config) };
}
