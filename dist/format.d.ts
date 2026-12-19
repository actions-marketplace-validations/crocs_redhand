import type { CheckResult } from "./types.js";
export declare function formatTerminal(result: CheckResult, useColor?: boolean): string;
export declare function formatAgentFeedback(result: CheckResult): string;
export declare function formatMarkdown(result: CheckResult): string;
export declare function formatSarif(result: CheckResult): string;
