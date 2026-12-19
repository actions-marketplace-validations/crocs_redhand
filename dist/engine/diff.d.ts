import type { LineDiff } from "../types.js";
export interface ComputedDiff {
    added: LineDiff[];
    removed: LineDiff[];
}
export declare function splitLines(content: string): string[];
export declare function diffLines(before: string, after: string): ComputedDiff;
