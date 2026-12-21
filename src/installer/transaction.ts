import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { atomicJson, digest, stateDir } from "./releases.js";
import { type Edit, type InstallOptions, write } from "./setup.js";

// A rollback record lives only in the user's private state, outside the
// target project. Never follow symlinks or overwrite subsequent edits.
type Saved = {
  file: string;
  original: string | null;
  expected: string | null;
  executable?: boolean;
  mode?: number;
};
interface Transaction {
  scope: string;
  root: string;
  target: string;
  version: string;
  state: "pending" | "complete";
  files: Saved[];
}
export function location(options: InstallOptions) {
  const root = fs.realpathSync.native(options.scope === "global" ? os.homedir() : options.cwd);
  const id = digest(JSON.stringify([options.scope, root])).slice(0, 24);
  return { root, record: path.join(stateDir(), "rollback", id + ".json") };
}

export function bytes(file: string): Buffer | null {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Expected a regular file at ${file}.`);
  return fs.readFileSync(file);
}

function encoded(content: string | null, binary?: boolean) {
  return content === null ? null : Buffer.from(content, binary ? "base64" : "utf8").toString("base64");
}

function guard(file: string) {
  let dir = path.dirname(file);
  while (dir !== path.dirname(dir)) {
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`Refusing to update through a symbolic link at ${dir}.`);
    }
    dir = path.dirname(dir);
  }
}

function check(item: Pick<Saved, "file">, expected: string | null) {
  guard(item.file);
  const value = bytes(item.file)?.toString("base64") ?? null;
  if (value !== expected) throw new Error(`Local changes at ${item.file}. Refusing to overwrite them.`);
}

function apply(entries: Edit[]) {
  const done: Edit[] = [];
  try {
    for (const entry of entries) {
      check(entry, entry.before);
      write(entry, entry.after);
      done.push(entry);
    }
  } catch (err) {
    for (const entry of done.reverse()) {
      check(entry, entry.after);
      write(entry, entry.before);
    }
    throw err;
  }
}

export function saveAndApply(options: InstallOptions, version: string, edits: Edit[]) {
  const { root, record } = location(options);
  const earlier = bytes(record);
  if (earlier && JSON.parse(earlier.toString()).state === "pending") {
    throw new Error("A previous update was interrupted. Use update --rollback first.");
  }
  const prepared = edits.map(e => ({
    ...e, binary: true, before: encoded(e.before, e.binary), after: encoded(e.after, e.binary),
  }));
  const files = prepared.map(e => {
    const original = e.before;
    check(e, original);
    const mode = original === null ? undefined : fs.statSync(e.file).mode & 0o777;
    return { file: e.file, original, expected: e.after === null ? null : digest(e.after), executable: e.executable, mode };
  });
  const tx: Transaction = { scope: options.scope, root, target: options.target, version, state: "pending", files };
  atomicJson(record, tx);
  try {
    apply(prepared);
  } catch (err) {
    // Keep a pending record if a partial write could not be unwound.
    if (files.every(f => (bytes(f.file)?.toString("base64") ?? null) === f.original)) {
      if (earlier) atomicJson(record, JSON.parse(earlier.toString()));
      else fs.rmSync(record, { force: true });
    }
    throw err;
  }
  atomicJson(record, { ...tx, state: "complete" });
  return record;
}

export function rollback(options: InstallOptions) {
  const { root, record } = location(options);
  const raw = bytes(record);
  if (!raw) throw new Error(`No Redhand update to roll back for this ${options.scope} scope.`);
  const tx = JSON.parse(raw.toString()) as Transaction;
  if (tx.root !== root || tx.scope !== options.scope ||
      (options.target !== "all" && options.target !== tx.target)) {
    throw new Error("Scope or target does not match the saved update.");
  }
  const changes: Edit[] = [];
  for (const item of tx.files) {
    guard(item.file);
    const current = bytes(item.file)?.toString("base64") ?? null;
    if (current === item.original) continue;
    if ((current === null ? null : digest(current)) !== item.expected) {
      throw new Error(`Edited after the update: ${item.file}. Rollback stopped before writing.`);
    }
    changes.push({ file: item.file, binary: true, before: current, after: item.original, executable: item.executable });
  }
  if (!options.dryRun) {
    apply(changes);
    for (const f of tx.files) if (f.mode !== undefined && f.original !== null) fs.chmodSync(f.file, f.mode);
    fs.rmSync(record);
  }
  return { status: options.dryRun ? "rollback-preview" : "rolled-back", version: tx.version, files: changes.map(f => f.file) };
}
