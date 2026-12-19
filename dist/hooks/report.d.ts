import type { CheckResult } from "../types.js";
type Decision = "blocked" | "observed" | "passed" | "limit" | "failed";
type ReportItem = {
    rule: string;
    file: string;
    line: number;
    severity: string;
};
interface Report {
    at: string;
    platform: string;
    decision: Decision;
    filesChecked: number;
    blocks: number;
    findings: ReportItem[];
    previous: ReportItem[];
}
export declare function clearReport(root: string, session: string): void;
export declare function readReport(root: string, session?: string): Report | undefined;
export declare function recordDecision(root: string, session: string, platform: string, decision: Decision, blocks: number, result?: CheckResult, bypass?: boolean): void;
export declare function formatReport(report: Report): string;
export {};
