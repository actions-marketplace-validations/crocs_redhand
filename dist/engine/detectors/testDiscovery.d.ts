import type { FileChange, Finding, RedhandConfig, TestCollection } from "../../types.js";
export declare function detectTestDiscovery(root: string, changes: FileChange[], config: RedhandConfig, collection?: TestCollection): Finding[];
