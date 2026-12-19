import type { FileChange, Finding, Language, RedhandConfig } from "../../types.js";
export interface ExportedSymbol {
    name: string;
    kind: "function" | "class" | "value" | "type";
    minArity?: number;
}
export interface BlastRadiusReport {
    target: string;
    exports: ExportedSymbol[];
    dependents: Array<{
        file: string;
        line: number;
        importedSymbols: string[];
    }>;
}
export declare function parseJsoncSafe(raw: string): Record<string, unknown> | null;
interface WorkspacePackageInfo {
    name: string;
    dirRel: string;
    exportsField?: unknown;
    entryHints: string[];
}
interface TsPathMapping {
    prefix: string;
    suffix: string;
    hasWildcard: boolean;
    targets: string[];
}
interface TsConfigScope {
    dirRel: string;
    baseUrlAbs: string;
    hasExplicitBaseUrl: boolean;
    mappings: TsPathMapping[];
}
export interface WorkspaceResolver {
    root: string;
    fileSet: Set<string>;
    packages: Map<string, WorkspacePackageInfo>;
    tsScopes: TsConfigScope[];
    pythonRoots: string[];
}
export declare function extractExports(content: string, lang: Language): Map<string, ExportedSymbol>;
export declare function buildWorkspaceResolver(root: string, allFiles: string[], config: RedhandConfig): WorkspaceResolver;
export declare function resolveRelativeImport(root: string, fromRelPath: string, specifier: string, fileSet?: Set<string>): string | null;
export declare function resolveJsTsImport(root: string, fromRelPath: string, specifier: string, resolver?: WorkspaceResolver): {
    resolved: string | null;
    isLocalExpectation: boolean;
};
export declare function resolvePythonImport(root: string, fromRelPath: string, moduleSpec: string, resolver?: WorkspaceResolver): string | null;
export declare function analyzeBlastRadius(root: string, targetRelPath: string, config: RedhandConfig): BlastRadiusReport;
export declare function detectBlastRadius(root: string, changes: FileChange[], config: RedhandConfig): Finding[];
export {};
