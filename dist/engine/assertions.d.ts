import type { FileChange, Finding, LineDiff } from "../types.js";
export interface AssertionLine extends LineDiff {
    scope?: string;
}
export declare function compareAssertions(change: FileChange, removed: AssertionLine[], added: AssertionLine[]): Finding[];
