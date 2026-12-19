import type { RedhandConfig } from "./types.js";
export declare const DEFAULT_IGNORE: string[];
export declare const DEFAULT_CONFIG: RedhandConfig;
export declare function loadConfig(root: string): RedhandConfig;
export declare function normalizePosix(filePath: string): string;
export declare function isIgnoredPath(relPath: string, ignoreList: string[]): boolean;
