import type { FileChange, Finding } from "../../types.js";
export declare function detectPhantomPackages(changes: FileChange[], verifyOnline: boolean): Promise<Finding[]>;
