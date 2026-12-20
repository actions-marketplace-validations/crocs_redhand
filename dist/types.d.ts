export type Severity = "error" | "warn";
export type DetectorId = "test-tampering" | "type-muzzling" | "hollow-stubs" | "blast-radius" | "phantom-packages" | "secret-safety" | "waiver";
export type Language = "ts" | "js" | "py" | "go" | "rs" | "json" | "toml" | "other";
export type FileStatus = "added" | "modified" | "deleted" | "scanned";
export type CheckMode = "git" | "snapshot" | "scan";
export interface LineDiff {
    line: number;
    text: string;
}
export interface FileChange {
    path: string;
    absPath: string;
    status: FileStatus;
    language: Language;
    isTest: boolean;
    before?: string;
    after: string;
    addedLines: LineDiff[];
    removedLines: LineDiff[];
}
export interface Finding {
    detector: DetectorId;
    rule: string;
    severity: Severity;
    file: string;
    line: number;
    message: string;
    snippet?: string;
    suggestion?: string;
}
export interface RedhandConfig {
    ignore: string[];
    disabledDetectors: DetectorId[];
    disabledRules: string[];
    failOnWarn: boolean;
    verifyPackages: boolean;
    maxStopBlocks: number;
    maxFileSizeBytes: number;
}
/** IDs from the same required run, aggregated across jobs by the caller. */
export interface TestCollection {
    profile: string;
    before: string[];
    after: string[];
}
export interface CheckOptions {
    collection?: TestCollection;
    cwd: string;
    mode?: CheckMode | "auto";
    baseRef?: string;
    sessionId?: string;
    gitSessionScoped?: boolean;
    staged?: boolean;
    agentMode?: boolean;
    verifyPackages?: boolean;
    failOnWarn?: boolean;
    files?: string[];
}
export interface SkippedFile {
    file: string;
    reason: "size-limit" | "unreadable" | "ignored" | "binary" | "no-baseline";
}
export interface CheckResult {
    comparison?: string;
    skipped?: SkippedFile[];
    timings?: {
        workspaceMs: number;
        detectorsMs: number;
        callersMs: number;
    };
    mode: CheckMode;
    root: string;
    filesChecked: number;
    findings: Finding[];
    errors: number;
    warnings: number;
    score: number;
    passed: boolean;
    durationMs: number;
}
