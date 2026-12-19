import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isIgnoredPath, normalizePosix } from "../config.js";
import type { CheckMode, FileChange, Language, RedhandConfig } from "../types.js";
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

export function detectLanguage(relPath: string): Language {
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

export function isTestFile(relPath: string): boolean {
  const norm = normalizePosix(relPath).toLowerCase();
  const base = path.basename(norm);

  if (
    /(^|\/)(__tests__|tests|test|spec|specs)\//.test(norm) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(base) ||
    /^test_.*\.py$/.test(base) ||
    /_test\.py$/.test(base) ||
    /_test\.go$/.test(base) ||
    /_test\.rs$/.test(base)
  ) {
    return true;
  }
  return false;
}

export function isTextReadable(absPath: string, maxBytes: number): boolean {
  const ext = path.extname(absPath).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) return false;

  let stat: fs.Stats;
  try {
    stat = fs.statSync(absPath);
  } catch {
    return false;
  }
  if (!stat.isFile() || stat.size > maxBytes) return false;

  try {
    const fd = fs.openSync(absPath, "r");
    const probe = Buffer.alloc(Math.min(stat.size, 512));
    fs.readSync(fd, probe, 0, probe.length, 0);
    fs.closeSync(fd);
    return !probe.includes(0);
  } catch {
    return false;
  }
}

export function detectGitRoot(cwd: string): string | null {
  try {
    const out = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
    return out ? path.resolve(out) : null;
  } catch {
    return null;
  }
}

function hasGitHead(root: string): boolean {
  try {
    execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
      cwd: root,
      stdio: ["ignore", "ignore", "ignore"],
      timeout: 3000,
    });
    return true;
  } catch {
    return false;
  }
}

function gitShow(root: string, ref: string, relPath: string): string | undefined {
  try {
    return execFileSync("git", ["show", `${ref}:${normalizePosix(relPath)}`], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 4000,
      maxBuffer: 10 * 1024 * 1024,
    });
  } catch {
    return undefined;
  }
}

function readUtf8Safe(absPath: string, maxBytes: number): string | null {
  if (!isTextReadable(absPath, maxBytes)) return null;
  try {
    return fs.readFileSync(absPath, "utf8");
  } catch {
    return null;
  }
}

function execGit(root: string, args: string[], timeout = 5000): string | null {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout,
      maxBuffer: 10 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

export function collectGitChanges(
  root: string,
  config: RedhandConfig,
  baseRef?: string,
): FileChange[] {
  const hasHead = hasGitHead(root);
  const compareRef = baseRef || (hasHead ? "HEAD" : undefined);
  const touched = new Map<string, "added" | "modified" | "deleted">();

  if (compareRef) {
    const nameStatus = execGit(root, ["diff", "--name-status", "--no-renames", compareRef]);
    if (nameStatus) {
      for (const rawLine of nameStatus.split(/\r?\n/)) {
        if (!rawLine.trim()) continue;
        const [code, ...rest] = rawLine.split("\t");
        const rel = normalizePosix(rest.join("\t"));
        if (!rel || isIgnoredPath(rel, config.ignore)) continue;
        if (code?.startsWith("D")) touched.set(rel, "deleted");
        else if (code?.startsWith("A")) touched.set(rel, "added");
        else touched.set(rel, "modified");
      }
    }
  } else {
    const staged = execGit(root, ["diff", "--cached", "--name-only"], 4000);
    if (staged) {
      for (const rawLine of staged.split(/\r?\n/)) {
        const rel = normalizePosix(rawLine.trim());
        if (rel && !isIgnoredPath(rel, config.ignore)) {
          touched.set(rel, "added");
        }
      }
    }
  }

  if (!baseRef) {
    const untracked = execGit(root, ["ls-files", "--others", "--exclude-standard"]);
    if (untracked) {
      for (const rawLine of untracked.split(/\r?\n/)) {
        const rel = normalizePosix(rawLine.trim());
        if (rel && !isIgnoredPath(rel, config.ignore) && !touched.has(rel)) {
          touched.set(rel, "added");
        }
      }
    }
  }

  const changes: FileChange[] = [];
  for (const [rel, status] of touched) {
    const absPath = path.resolve(root, rel);
    const before = compareRef && status !== "added" ? gitShow(root, compareRef, rel) : undefined;
    const after = status === "deleted" ? "" : readUtf8Safe(absPath, config.maxFileSizeBytes);

    if (after === null) continue;
    if (status === "deleted" && before === undefined) continue;

    const { added, removed } =
      before !== undefined
        ? diffLines(before, after)
        : {
            added: splitLines(after).map((text, idx) => ({ line: idx + 1, text })),
            removed: [],
          };

    changes.push({
      path: rel,
      absPath,
      status,
      language: detectLanguage(rel),
      isTest: isTestFile(rel),
      before,
      after,
      addedLines: added,
      removedLines: removed,
    });
  }

  return changes;
}

interface GitBaselineFile {
  status: "added" | "modified" | "deleted";
  content: string;
}

interface GitSessionBaseline {
  root: string;
  mutated: boolean;
  capturedAt: number;
  dirtyBefore: Record<string, GitBaselineFile>;
}

function getGitBaselinePath(root: string, sessionId = "default"): string {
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

export function readGitSessionBaseline(root: string, sessionId = "default"): GitSessionBaseline | null {
  const p = getGitBaselinePath(root, sessionId);
  if (!fs.existsSync(p)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as GitSessionBaseline;
    if (parsed && typeof parsed.dirtyBefore === "object") return parsed;
  } catch {
    return null;
  }
  return null;
}

export function captureGitSessionBaseline(
  gitRoot: string,
  config: RedhandConfig,
  sessionId = "default",
  mutated = false,
): void {
  const currentDirty = collectGitChanges(gitRoot, config);
  const dirtyBefore: Record<string, GitBaselineFile> = {};
  for (const ch of currentDirty) {
    if (ch.status === "added" || ch.status === "modified" || ch.status === "deleted") {
      dirtyBefore[ch.path] = { status: ch.status, content: ch.after };
    }
  }
  const store: GitSessionBaseline = {
    root: path.resolve(gitRoot),
    mutated,
    capturedAt: Date.now(),
    dirtyBefore,
  };
  const p = getGitBaselinePath(gitRoot, sessionId);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(store), "utf8");
}

export function markGitSessionMutated(
  gitRoot: string,
  config: RedhandConfig,
  sessionId = "default",
): void {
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

export function clearGitSessionBaseline(gitRoot: string, sessionId = "default"): void {
  const p = getGitBaselinePath(gitRoot, sessionId);
  if (fs.existsSync(p)) {
    fs.rmSync(p, { force: true });
  }
}

export function collectGitSessionChanges(
  gitRoot: string,
  config: RedhandConfig,
  sessionId = "default",
): FileChange[] {
  const baseline = readGitSessionBaseline(gitRoot, sessionId);
  const current = collectGitChanges(gitRoot, config);
  if (!baseline) return current;

  const scoped: FileChange[] = [];
  for (const ch of current) {
    const prev = baseline.dirtyBefore[ch.path];
    if (!prev) {
      scoped.push(ch);
      continue;
    }

    // File was already dirty before the agent acted and has not changed at all.
    if (prev.status === ch.status && prev.content === ch.after) {
      continue;
    }

    if (ch.status === "deleted") {
      scoped.push({
        ...ch,
        before: prev.content,
        removedLines: splitLines(prev.content).map((text, idx) => ({ line: idx + 1, text })),
      });
      continue;
    }

    const { added, removed } = diffLines(prev.content, ch.after);
    if (added.length === 0 && removed.length === 0) continue;

    scoped.push({
      ...ch,
      status: prev.status === "deleted" ? "added" : "modified",
      before: prev.status === "deleted" ? undefined : prev.content,
      addedLines: added,
      removedLines: removed,
    });
  }

  return scoped;
}

interface SnapshotEntry {
  existed: boolean;
  content: string;
  capturedAt: number;
}

interface SnapshotStore {
  root: string;
  files: Record<string, SnapshotEntry>;
}

function getSnapshotStorePath(root: string, sessionId?: string): string {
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

function readSnapshotStore(storePath: string, root: string): SnapshotStore {
  try {
    const parsed = JSON.parse(fs.readFileSync(storePath, "utf8")) as SnapshotStore;
    if (parsed && typeof parsed.files === "object") return parsed;
  } catch {
    return { root: path.resolve(root), files: {} };
  }
  return { root: path.resolve(root), files: {} };
}

export function recordFileSnapshot(
  root: string,
  targetPath: string,
  config: RedhandConfig,
  sessionId?: string,
): boolean {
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
  if (store.files[rel]) {
    return false;
  }

  let existed = false;
  let content = "";
  if (fs.existsSync(absTarget)) {
    const text = readUtf8Safe(absTarget, config.maxFileSizeBytes);
    if (text === null) return false;
    existed = true;
    content = text;
  }

  store.files[rel] = { existed, content, capturedAt: Date.now() };
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  fs.writeFileSync(storePath, JSON.stringify(store), "utf8");
  return true;
}

export function captureFolderBaseline(
  root: string,
  config: RedhandConfig,
  sessionId?: string,
): number {
  const absRoot = path.resolve(root);
  const storePath = getSnapshotStorePath(absRoot, sessionId);
  const store: SnapshotStore = { root: absRoot, files: {} };
  const files = walkFiles(absRoot, config);

  for (const rel of files) {
    const absPath = path.resolve(absRoot, rel);
    const content = readUtf8Safe(absPath, config.maxFileSizeBytes);
    if (content === null) continue;
    store.files[rel] = { existed: true, content, capturedAt: Date.now() };
  }

  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  fs.writeFileSync(storePath, JSON.stringify(store), "utf8");
  return Object.keys(store.files).length;
}

export function hasSnapshots(root: string, sessionId?: string): boolean {
  return fs.existsSync(getSnapshotStorePath(root, sessionId));
}

export function clearSnapshots(root: string, sessionId?: string): void {
  const storePath = getSnapshotStorePath(root, sessionId);
  if (fs.existsSync(storePath)) {
    fs.rmSync(storePath, { force: true });
  }
}

export function collectSnapshotChanges(
  root: string,
  config: RedhandConfig,
  sessionId?: string,
): FileChange[] {
  const absRoot = path.resolve(root);
  const storePath = getSnapshotStorePath(absRoot, sessionId);
  if (!fs.existsSync(storePath)) return [];

  const store = readSnapshotStore(storePath, absRoot);
  const changes: FileChange[] = [];
  const seen = new Set<string>();

  for (const [rel, entry] of Object.entries(store.files)) {
    if (isIgnoredPath(rel, config.ignore)) continue;
    seen.add(rel);
    const absPath = path.resolve(absRoot, rel);
    const existsNow = fs.existsSync(absPath);

    if (!entry.existed && !existsNow) continue;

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
    if (after === null) continue;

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

    if (entry.content === after) continue;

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
  if (Object.keys(store.files).length > 0) {
    const oldest = Math.min(...Object.values(store.files).map((f) => f.capturedAt));
    for (const rel of walkFiles(absRoot, config)) {
      if (seen.has(rel)) continue;
      const absPath = path.resolve(absRoot, rel);
      try {
        const stat = fs.statSync(absPath);
        if (stat.mtimeMs < oldest - 500) continue;
      } catch {
        continue;
      }
      const after = readUtf8Safe(absPath, config.maxFileSizeBytes);
      if (after === null) continue;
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

  return changes;
}

export function walkFiles(root: string, config: RedhandConfig): string[] {
  const results: string[] = [];
  const absRoot = path.resolve(root);

  function visit(dir: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      const rel = normalizePosix(path.relative(absRoot, full));
      if (!rel || isIgnoredPath(rel, config.ignore)) continue;

      if (entry.isDirectory()) {
        visit(full);
      } else if (entry.isFile()) {
        results.push(rel);
      }
    }
  }

  visit(absRoot);
  return results;
}

export function collectFullScan(
  root: string,
  config: RedhandConfig,
  onlyFiles?: string[],
): FileChange[] {
  const absRoot = path.resolve(root);
  const relFiles =
    onlyFiles && onlyFiles.length > 0
      ? onlyFiles.map((f) => normalizePosix(path.isAbsolute(f) ? path.relative(absRoot, f) : f))
      : walkFiles(absRoot, config);

  const changes: FileChange[] = [];
  for (const rel of relFiles) {
    if (!rel || rel.startsWith("..") || isIgnoredPath(rel, config.ignore)) continue;
    const absPath = path.resolve(absRoot, rel);
    const after = readUtf8Safe(absPath, config.maxFileSizeBytes);
    if (after === null) continue;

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

export function resolveWorkspaceChanges(
  cwd: string,
  config: RedhandConfig,
  requestedMode: CheckMode | "auto" = "auto",
  baseRef?: string,
  sessionId?: string,
  onlyFiles?: string[],
  gitSessionScoped = false,
): { mode: CheckMode; root: string; changes: FileChange[] } {
  const absCwd = path.resolve(cwd);

  if (onlyFiles && onlyFiles.length > 0) {
    const gitRoot = detectGitRoot(absCwd);
    const root = gitRoot ?? absCwd;
    return { mode: "scan", root, changes: collectFullScan(root, config, onlyFiles) };
  }

  if (requestedMode === "scan") {
    const gitRoot = detectGitRoot(absCwd);
    const root = gitRoot ?? absCwd;
    return { mode: "scan", root, changes: collectFullScan(root, config) };
  }

  if (requestedMode === "snapshot") {
    return {
      mode: "snapshot",
      root: absCwd,
      changes: collectSnapshotChanges(absCwd, config, sessionId),
    };
  }

  if (requestedMode === "git") {
    const gitRoot = detectGitRoot(absCwd);
    if (!gitRoot) {
      throw new Error(`Not inside a Git repository: ${absCwd}. Use --mode scan or snapshot.`);
    }
    const changes =
      gitSessionScoped && !baseRef
        ? collectGitSessionChanges(gitRoot, config, sessionId)
        : collectGitChanges(gitRoot, config, baseRef);
    return { mode: "git", root: gitRoot, changes };
  }

  // Auto mode: prefer Git when available, otherwise snapshot cache, otherwise full folder scan.
  const gitRoot = detectGitRoot(absCwd);
  if (gitRoot) {
    const changes =
      gitSessionScoped && !baseRef
        ? collectGitSessionChanges(gitRoot, config, sessionId)
        : collectGitChanges(gitRoot, config, baseRef);
    return { mode: "git", root: gitRoot, changes };
  }

  if (hasSnapshots(absCwd, sessionId)) {
    return {
      mode: "snapshot",
      root: absCwd,
      changes: collectSnapshotChanges(absCwd, config, sessionId),
    };
  }

  return { mode: "scan", root: absCwd, changes: collectFullScan(absCwd, config) };
}
