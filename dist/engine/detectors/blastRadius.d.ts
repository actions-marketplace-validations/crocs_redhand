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
export declare function extractExports(content: string, lang: Language): Map<string, ExportedSymbol>;
export declare function resolveRelativeImport(root: string, fromRelPath: string, specifier: string): string | null;
export declare function resolvePythonImport(root: string, fromRelPath: string, moduleSpec: string): string | null;
export declare function analyzeBlastRadius(root: string, targetRelPath: string, config: RedhandConfig): BlastRadiusReport;
export declare function detectBlastRadius(root: string, changes: FileChange[], config: RedhandConfig): Finding[];
