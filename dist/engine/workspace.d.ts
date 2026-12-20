import type { CheckMode, FileChange, Language, RedhandConfig, SkippedFile } from "../types.js";
export declare function detectLanguage(relPath: string): Language;
export declare function isTestFile(relPath: string): boolean;
export declare function isTextReadable(absPath: string, maxBytes: number): boolean;
export declare function detectGitRoot(cwd: string): string | null;
export declare function collectGitChanges(root: string, config: RedhandConfig, baseRef?: string, staged?: boolean, skipped?: SkippedFile[]): FileChange[];
interface GitBaselineFile {
    status: "added" | "modified" | "deleted";
    content: string;
}
interface GitSessionBaseline {
    head?: string | null;
    config?: RedhandConfig;
    root: string;
    mutated: boolean;
    capturedAt: number;
    dirtyBefore: Record<string, GitBaselineFile>;
}
export declare function readGitSessionBaseline(root: string, sessionId?: string): GitSessionBaseline | null;
export declare function captureGitSessionBaseline(gitRoot: string, config: RedhandConfig, sessionId?: string, mutated?: boolean): void;
export declare function markGitSessionMutated(gitRoot: string, config: RedhandConfig, sessionId?: string): void;
export declare function clearGitSessionBaseline(gitRoot: string, sessionId?: string): void;
export declare function collectGitSessionChanges(gitRoot: string, config: RedhandConfig, sessionId?: string, skipped?: SkippedFile[]): FileChange[];
export declare function recordFileSnapshot(root: string, targetPath: string, config: RedhandConfig, sessionId?: string): boolean;
export declare function captureFolderBaseline(root: string, config: RedhandConfig, sessionId?: string, keepOriginals?: boolean): number;
export declare function hasSnapshots(root: string, sessionId?: string): boolean;
export declare function clearSnapshots(root: string, sessionId?: string): void;
export declare function collectSnapshotChanges(root: string, config: RedhandConfig, sessionId?: string, skipped?: SkippedFile[], selected?: Set<string>): FileChange[];
export declare function walkFiles(root: string, config: RedhandConfig): string[];
export declare function collectFullScan(root: string, config: RedhandConfig, onlyFiles?: string[], skipped?: SkippedFile[]): FileChange[];
export declare function resolveWorkspaceChanges(cwd: string, config: RedhandConfig, requestedMode?: CheckMode | "auto", baseRef?: string, sessionId?: string, onlyFiles?: string[], gitSessionScoped?: boolean, staged?: boolean, gitRoot?: string | null): {
    mode: CheckMode;
    root: string;
    changes: FileChange[];
    skipped: SkippedFile[];
};
export {};
