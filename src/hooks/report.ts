import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CheckResult } from "../types.js";

type Decision = "blocked" | "observed" | "passed" | "limit" | "failed";
type ReportItem = { rule: string; file: string; line: number; severity: string };

interface Report {
  at: string;
  platform: string;
  decision: Decision;
  filesChecked: number;
  blocks: number;
  findings: ReportItem[];
  previous: ReportItem[];
}

function location(root: string, session?: string): string {
  // Git can expand Windows 8.3 aliases in TEMP (e.g. RUNNER~1) and change
  // the drive letter case. Both spellings must address the same history.
  const real = fs.realpathSync.native(root);
  const canonical = process.platform === "win32" ? real.toLowerCase() : real;
  const key = crypto.createHash("sha256")
    .update(JSON.stringify([canonical, session ?? null])).digest("hex").slice(0, 24);
  return path.join(os.tmpdir(), "redhand-reports", `${key}.json`);
}

export function clearReport(root: string, session: string): void {
  for (const file of [location(root), location(root, session)]) fs.rmSync(file, { force: true });
}

export function readReport(root: string, session?: string): Report | undefined {
  try {
    return JSON.parse(fs.readFileSync(location(root, session), "utf8")) as Report;
  } catch {
    return undefined;
  }
}

// Store only rule ids and locations. Reports must never affect a hook decision.
export function recordDecision(
  root: string, session: string, platform: string, decision: Decision,
  blocks: number, result?: CheckResult, bypass = false,
): void {
  try {
    const last = blocks > 0 ? readReport(root, session) : undefined;
    const previous = new Map<string, ReportItem>();
    if (last?.decision === "blocked") {
      for (const item of [...last.previous, ...last.findings]) {
        previous.set(`${item.file}:${item.line}:${item.rule}`, item);
      }
    }
    const findings = result?.findings.map(({ file, line, severity, rule }) =>
      ({ file, line, severity, rule })) ?? [];
    if (bypass) findings.push({ file: "shell", line: 1, rule: "hook-bypass", severity: "error" });
    const report: Report = {
      at: new Date().toISOString(), platform, decision, filesChecked: result?.filesChecked ?? 0,
      blocks: blocks + (decision === "blocked" && !bypass ? 1 : 0),
      findings, previous: [...previous.values()],
    };
    const output = JSON.stringify(report);
    fs.mkdirSync(path.dirname(location(root)), { recursive: true, mode: 0o700 });
    for (const dest of [location(root, session), location(root)]) {
      fs.writeFileSync(dest, output, { mode: 0o600 });
    }
  } catch {
    return;
  }
}

export function formatReport(report: Report): string {
  const lines = [
    `Redhand  /  ${report.platform}  /  ${report.at}`,
    `${report.decision.toUpperCase()}  ·  ${report.filesChecked} files checked  ·  ${report.blocks} stop blocks`,
  ];
  for (const item of report.previous) {
    lines.push(`  earlier  ${item.file}:${item.line}  [${item.rule}]`);
  }
  for (const item of report.findings) {
    lines.push(`  ${item.severity}  ${item.file}:${item.line}  [${item.rule}]`);
  }
  if (report.decision === "limit") lines.push("Retry limit reached. Review the remaining findings.");
  if (report.decision === "failed") lines.push("Check failed to run. Inspect the hook log.");
  return lines.join("\n");
}
