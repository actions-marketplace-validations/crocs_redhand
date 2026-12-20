import crypto from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import { isTestFile } from "../engine/workspace.js";

// Persist only this allowlist. A test name, command, assertion text or log
// line can contain private data. A command exit is not a test verdict.
export interface TestEvent {
  kind: "test-failed" | "test-passed" | "command-failed" | "unresolved";
  id?: string;
  file?: string;
  source?: string;
  expected?: number;
  received?: number;
}

function hash(value: string | Buffer): string {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 24);
}

export function sourceId(root: string, file: string): string | undefined {
  try {
    const abs = path.resolve(root, file);
    const rel = path.relative(fs.realpathSync(root), fs.realpathSync(abs));
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || !isTestFile(rel)) return;
    const stat = fs.statSync(abs);
    if (!stat.isFile() || stat.size > 512 * 1024) return;
    return hash(fs.readFileSync(abs));
  } catch {
    return;
  }
}

export function isTestCommand(command: string): boolean {
  return /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|(?:npx\s+)?(?:vitest|jest|pytest)\b|python3?\s+-m\s+pytest\b|node\s+(?:--test\b|\S+\.(?:test|spec)\.[cm]?js\b)|go\s+test\b|cargo\s+test\b)/.test(command.trim());
}

function output(response: unknown): { text: string; code?: number } {
  if (typeof response === "string") return { text: response };
  if (!response || typeof response !== "object") return { text: "" };
  const obj = response as Record<string, unknown>;
  const status = obj.exit_code ?? obj.exitCode ?? obj.return_code;
  const text = [obj.stdout, obj.stderr, obj.output, obj.content, obj.error]
    .filter(v => typeof v === "string").join("\n");
  return { text, code: typeof status === "number" ? status : undefined };
}

export function observeTest(
  root: string, cwd: string, command: string, response: unknown, failed: boolean, prior?: TestEvent,
): TestEvent | undefined {
  if (!isTestCommand(command)) return;
  if (/[;&|<>\n]/.test(command)) return { kind: "unresolved" };
  const { text, code } = output(response);
  if (text.length > 512 * 1024) return { kind: "unresolved" };
  const clean = text.replace(/\x1b\[[0-9;]*m/g, "");
  const exit = code ?? Number(clean.match(/(?:Process exited with code|Exit code:)\s*(-?\d+)/)?.[1]);
  const failure = failed || (Number.isFinite(exit) && exit !== 0);
  const cases: TestEvent[] = [];
  const sources = new Map<string, string | undefined>();
  const explicit = command.split(/\s+/).filter(v => isTestFile(v));
  const add = (ok: boolean, name: string, target?: string) => {
    const item: TestEvent = {
      kind: ok ? "test-passed" : "test-failed",
      id: hash(JSON.stringify([cwd, command.trim(), name.trim()])),
    };
    const file = target ?? (explicit.length === 1 ? explicit[0] : undefined);
    if (file && /^[\w./-]+$/.test(file)) {
      const rel = path.relative(root, path.resolve(cwd, file)).replace(/\\/g, "/");
      if (!sources.has(rel)) sources.set(rel, sourceId(root, rel));
      const source = sources.get(rel);
      if (source) Object.assign(item, { file: rel, source });
    }
    cases.push(item);
  };
  // Named outcomes only. Never upgrade an aggregate "all passed" line to
  // evidence that a particular scenario was collected and passed.
  for (const row of clean.split(/\r?\n/)) {
    const line = row.trim();
    const py = line.match(/^(\S+\.py)::(.+?)\s+(PASSED|FAILED|ERROR)(?:\s+\[.*\])?$/);
    const tap = line.match(/^(not ok|ok) \d+ - (.+)$/);
    const js = line.match(/^([✓✔×✗✕])\s+(.+?)(?:\s+\(?[\d.]+\s*m?s\)?)?$/);
    const go = line.match(/^--- (FAIL|PASS): (\S+) \([\d.]+s\)$/);
    const rust = line.match(/^test (\S+) \.\.\. (ok|FAILED)$/);
    if (py) add(py[3] === "PASSED", py[1] + "::" + py[2], py[1]);
    else if (tap && !/ # (?:SKIP|TODO)/i.test(line)) add(tap[1] === "ok", tap[2]!);
    else if (js) add("✓✔".includes(js[1]!), js[2]!);
    else if (go) add(go[1] === "PASS", go[2]!);
    else if (rust) add(rust[2] === "ok", rust[1]!);
    if (cases.length > 2000) return { kind: "unresolved" };
  }
  const same = prior?.id ? cases.filter(c => c.id === prior.id) : [];
  const hit = same.length === 1 ? same[0] : cases.find(c => c.kind === "test-failed");
  if (!hit || (hit.kind === "test-passed" && (failure || !prior?.source || hit.source !== prior.source))) {
    return { kind: failure ? "command-failed" : "unresolved" };
  }
  if (hit.kind === "test-failed" && cases.filter(c => c.kind === "test-failed").length === 1) {
    const pair = clean.match(/\bExpected:\s*([1-5]\d\d)\s+(?:Received|actual):\s*([1-5]\d\d)\b/i);
    if (pair) {
      hit.expected = Number(pair[1]);
      hit.received = Number(pair[2]);
    }
  }
  return hit;
}
