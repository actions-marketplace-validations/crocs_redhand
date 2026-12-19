import type { FileChange, Finding } from "../types.js";
type ParsedWaiver = {
    kind: "valid";
    rules: string[];
    reason: string;
    until: string;
    normalizedKey: string;
} | {
    kind: "expired";
    rules: string[];
    reason: string;
    until: string;
    normalizedKey: string;
} | {
    kind: "invalid";
};
export declare function parseWaiverDirective(comment: string, todayIso: string): ParsedWaiver | null;
export interface WaiverOptions {
    agentMode?: boolean;
    todayIso?: string;
}
export declare function applyWaivers(changes: FileChange[], findings: Finding[], options?: WaiverOptions): Finding[];
export {};
