export type InstallTarget = "antigravity" | "claude" | "codex" | "cursor" | "git" | "all";
export type InstallScope = "project" | "global";
export interface InstallOptions {
    cwd: string;
    target: InstallTarget;
    scope: InstallScope;
}
export interface InstallAction {
    target: string;
    status: "installed" | "skipped";
    path: string;
    note?: string;
}
export declare function runInstall(options: InstallOptions): InstallAction[];
