import type { CheckResult } from "../types.js";
import { type TestEvent } from "./evidence.js";
type Decision = "running" | "blocked" | "observed" | "passed" | "unchanged" | "limit" | "stalled" | "incomplete" | "failed" | "cancelled";
type ReportItem = {
    rule: string;
    file: string;
    line: number;
    severity: string;
};
type Step = {
    at: string;
    decision: Decision;
    findings: ReportItem[];
} | ({
    at: string;
} & TestEvent);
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
export declare function readReport(root: string, session?: string): Report | undefined;
export declare function clearReport(root: string, session?: string): void;
export declare function lastActivity(root: string, platform: string): {
    at: string;
    event: string;
    version: string;
} | undefined;
export declare function noteActivity(root: string, platform: string, event: string): void;
export declare function recordTest(root: string, session: string, platform: string, item: TestEvent): void;
export declare function invalidateTest(root: string, session: string, platform: string): void;
export declare function recordDecision(root: string, session: string, platform: string, decision: Decision, blocks: number, result?: CheckResult, bypass?: boolean, signature?: string): boolean;
export declare function formatReport(report: Report): string;
export {};
