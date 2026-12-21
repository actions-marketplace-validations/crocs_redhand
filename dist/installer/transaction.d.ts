import { type Edit, type InstallOptions } from "./setup.js";
export declare function location(options: InstallOptions): {
    root: string;
    record: string;
};
export declare function bytes(file: string): Buffer | null;
export declare function saveAndApply(options: InstallOptions, version: string, edits: Edit[]): string;
export declare function rollback(options: InstallOptions): {
    status: string;
    version: string;
    files: string[];
};
