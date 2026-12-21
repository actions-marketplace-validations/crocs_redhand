import { type InstallOptions } from "./setup.js";
interface Source {
    root: string;
    current: string;
    latest: () => Promise<string>;
    download: (v: string, staging: string) => Promise<string>;
}
export declare function update(options: InstallOptions & {
    rollback?: boolean;
}, source?: Source): Promise<{
    status: string;
    version: string;
    files: string[];
} | {
    status: string;
    hints: string[];
    channel: string;
    current: string;
    scope: import("./setup.js").InstallScope;
} | {
    status: string;
    latest: string;
    targets: {
        target: "git" | "antigravity" | "claude" | "codex" | "cursor";
        mode: string;
        channel: string;
        installed: string | undefined;
    }[];
    destination: string;
    channel: string;
    current: string;
    scope: import("./setup.js").InstallScope;
}>;
export {};
