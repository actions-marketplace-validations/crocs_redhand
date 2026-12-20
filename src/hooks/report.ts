import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { version } from "../package.js";
import type { CheckResult } from "../types.js";
import { sourceId, type TestEvent } from "./evidence.js";

type Decision = "running" | "blocked" | "observed" | "passed" | "unchanged" | "limit" | "stalled" | "incomplete" | "failed" | "cancelled";
type ReportItem = { rule: string; file: string; line: number; severity: string };
type Step = { at: string; decision: Decision; findings: ReportItem[] } | ({ at: string } & TestEvent);
export interface Report {
  at: string;
  version: string;
  sessionKey?: string;
  platform: string;
  decision: Decision;
  filesChecked: number;
  blocks: number;
  findings: ReportItem[];
  previous: ReportItem[];
  timeline: Step[];
  firstFailure?: TestEvent;
  lastTest?: TestEvent;
  testStatus: "unconfirmed" | "failed" | "passed" | "stale";
  signature?: string;
  comparison?: string;
  skipped?: number;
  truncated?: boolean;
}

const store = () => path.join(os.tmpdir(), "redhand-reports");
const retention = 7 * 24 * 60 * 60 * 1000;
const maxSteps = 24;
const maxItems = 48;
function location(root: string, session?: string): string {
  // Git can expand Windows 8.3 aliases in TEMP and change drive letter case.
  const real = fs.realpathSync.native(root);
  const canonical = process.platform === "win32" ? real.toLowerCase() : real;
  const key = crypto.createHash("sha256")
    .update(JSON.stringify([canonical, session ?? null])).digest("hex").slice(0, 24);
  return path.join(store(), `${key}.json`);
}

function write(file: string, value: object) {
  fs.mkdirSync(store(), { recursive: true, mode: 0o700 });
  const tmp = file + "." + crypto.randomUUID();
  try {
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function read<T extends { at: string }>(file: string): T | undefined {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8")) as T;
    if (Date.now() - Date.parse(value.at) < retention) return value;
  } catch { /* Missing or invalid metadata is not evidence. */ }
}

export function readReport(root: string, session?: string): Report | undefined {
  return read<Report>(location(root, session));
}

export function clearReport(root: string, session?: string): void {
  const file = location(root, session);
  const latest = location(root);
  const key = read<Report>(latest)?.sessionKey;
  if (key && /^[a-f0-9]{24}$/.test(key)) {
    const matching = path.join(store(), `${key}.json`);
    if (!session || matching === file) {
      fs.rmSync(matching, { force: true });
      fs.rmSync(latest, { force: true });
    }
  } else if (session && read<Report>(file)?.at === read<Report>(latest)?.at) {
    fs.rmSync(latest, { force: true });
  }
  fs.rmSync(file, { force: true });
}

function activityPath(root: string, platform: string) {
  return location(root) + "." + platform + ".seen";
}

export function lastActivity(root: string, platform: string) {
  return read<{ at: string; event: string; version: string }>(activityPath(root, platform));
}

export function noteActivity(root: string, platform: string, event: string) {
  if (!["sessionstart", "pretooluse", "stop", "afterfileedit", "beforeshellexecution", "interrupt"].includes(event)) return;
  try {
    write(activityPath(root, platform), { at: new Date().toISOString(), version, event });
    if (event === "sessionstart") {
      const cutoff = Date.now() - retention;
      for (const name of fs.readdirSync(store())) {
        if (!/^[0-9a-f]{24}\.json(?:\.[a-z]+\.seen)?$/.test(name)) continue;
        const file = path.join(store(), name);
        if (fs.statSync(file).mtimeMs < cutoff) fs.rmSync(file, { force: true });
      }
    }
  } catch { /* Reporting must never break a hook. */ }
}

function active(root: string, session: string, platform: string): Report {
  const previous = readReport(root, session);
  if (previous?.platform === platform && previous.timeline &&
      ["running", "blocked", "failed"].includes(previous.decision)) return previous;
  return {
    at: new Date().toISOString(), version, platform, decision: "running",
    filesChecked: 0, blocks: 0, findings: [], previous: [], timeline: [], testStatus: "unconfirmed",
  };
}

function save(root: string, session: string, data: Report, step?: Step) {
  data.at = new Date().toISOString();
  data.version = version;
  data.sessionKey = path.basename(location(root, session), ".json");
  if (step) data.timeline.push(step);
  if (data.timeline.length > maxSteps) {
    data.truncated = true;
    data.timeline = data.timeline.slice(-maxSteps);
  }
  write(location(root, session), data);
  write(location(root), data);
}

export function recordTest(root: string, session: string, platform: string, item: TestEvent) {
  try {
    const report = active(root, session, platform);
    if (item.kind === "test-failed") report.firstFailure ??= item;
    report.lastTest = item;
    report.testStatus = item.kind === "test-passed" ? "passed" :
      item.kind === "test-failed" ? "failed" : "unconfirmed";
    save(root, session, report, { at: new Date().toISOString(), ...item });
  } catch { /* Diagnostics are best effort. */ }
}

export function invalidateTest(root: string, session: string, platform: string) {
  try {
    const report = active(root, session, platform);
    if (report.testStatus !== "passed" && report.testStatus !== "failed") return;
    report.testStatus = "stale";
    save(root, session, report);
  } catch { /* Diagnostics are best effort. */ }
}

export function recordDecision(
  root: string, session: string, platform: string, decision: Decision,
  blocks: number, result?: CheckResult, bypass = false, signature?: string,
): boolean {
  try {
    const report = active(root, session, platform);
    const previous = new Map<string, ReportItem>();
    for (const item of [...report.previous, ...report.findings]) {
      previous.set(`${item.file}:${item.line}:${item.rule}`, item);
    }
    const findings = result?.findings.slice(0, maxItems).map(({ file, line, severity, rule }) =>
      ({ file: file.slice(0, 320), line, severity, rule })) ?? [];
    if (bypass) findings.push({ file: "shell", line: 1, rule: "hook-bypass", severity: "error" });
    if ((result?.findings.length ?? 0) > maxItems || previous.size > maxItems) report.truncated = true;
    report.previous = [...previous.values()].slice(-maxItems);
    report.blocks = blocks + (decision === "blocked" && !bypass ? 1 : 0);
    report.filesChecked = result?.filesChecked ?? 0;
    report.comparison = result?.comparison;
    report.skipped = result?.skipped?.length;
    report.decision = decision;
    report.findings = findings;
    report.signature = signature;
    const last = report.lastTest;
    if (last?.source && last.file && last.source !== sourceId(root, last.file)) report.testStatus = "stale";
    save(root, session, report, { at: new Date().toISOString(), decision, findings });
    return true;
  } catch {
    return false;
  }
}

function testLabel(event: TestEvent): string {
  const value = event.expected !== undefined ? ` (expected ${event.expected}, received ${event.received})` : "";
  return `${event.kind} ${event.file ?? ""}${event.id ? " #" + event.id.slice(0, 8) : ""}${value}`.trim();
}

export function formatReport(report: Report): string {
  const lines = [
    `Redhand  /  ${report.platform}  /  ${report.at}`,
    `${report.decision.toUpperCase()}  ·  ${report.filesChecked} files checked  ·  ${report.blocks} stop blocks`,
  ];
  if (report.comparison) lines.push(`Comparison: ${report.comparison}`);
  if (report.skipped) lines.push(`PARTIAL  ${report.skipped} files skipped`);
  if (report.firstFailure) lines.push(`First observed failure: ${testLabel(report.firstFailure)}`);
  if (report.truncated) lines.push("History truncated.");
  if (report.timeline?.length) {
    for (const [i, step] of report.timeline.entries()) {
      const prefix = String(i + 1).padStart(2, "0");
      lines.push(`${prefix}  ${"decision" in step ? step.decision.toUpperCase() : testLabel(step)}`);
      if ("decision" in step) for (const item of step.findings) {
        lines.push(`    ${item.severity}  ${item.file}:${item.line}  [${item.rule}]`);
      }
    }
  } else {
    for (const item of [...report.previous, ...report.findings]) {
      lines.push(`  ${item.severity}  ${item.file}:${item.line}  [${item.rule}]`);
    }
  }
  const evidence = report.testStatus === "passed" ? "the previously failing case passed with the same test source"
    : report.testStatus ?? "unconfirmed";
  lines.push(`Test evidence: ${evidence}. Static checks alone do not verify a fix.`);
  if (report.decision === "limit") lines.push("Retry limit reached. Review the remaining findings.");
  if (report.decision === "stalled") lines.push("The same findings recurred. Review them before accepting the change.");
  if (report.decision === "failed") lines.push("Check failed to run. Inspect the hook log.");
  if (report.decision === "incomplete") lines.push("Check scope, missing baselines or skipped files.");
  if (report.decision === "unchanged") lines.push("No eligible changes relative to the baseline.");
  return lines.join("\n");
}
