import type { FileChange, Finding, LineDiff } from "../types.js";
export interface AssertionLine extends LineDiff {
    scope?: string;
    gap?: number;
}
export declare function compareAssertions(change: FileChange, removed: AssertionLine[], added: AssertionLine[], dropped: number): Finding[];
