export type InstallTarget = "antigravity" | "claude" | "codex" | "cursor" | "git" | "all";
export type InstallScope = "project" | "global";
type Target = Exclude<InstallTarget, "all">;
export interface InstallOptions {
    cwd: string;
    target: InstallTarget;
    scope: InstallScope;
    dryRun?: boolean;
    observe?: boolean;
    uninstall?: boolean;
}
export interface InstallAction {
    target: string;
    status: "installed" | "uninstalled" | "skipped" | "planned";
    path: string;
    note?: string;
}
export declare function runInstall(options: InstallOptions): InstallAction[];
export declare function doctor(options: InstallOptions): {
    version: string;
    scope: InstallScope;
    diagnostics: ({
        lastEvent: {
            at: string;
            event: string;
            version: string;
        } | undefined;
        target: Target;
        status: string;
        file: string;
        mode?: undefined;
        pending?: undefined;
        reason?: undefined;
    } | {
        lastEvent: {
            at: string;
            event: string;
            version: string;
        } | undefined;
        target: Target;
        file: string;
        status: string;
        mode: string;
        pending: string[];
        reason?: undefined;
    } | {
        lastEvent: {
            at: string;
            event: string;
            version: string;
        } | undefined;
        target: Target;
        file: string;
        status: string;
        reason: string;
        mode?: undefined;
        pending?: undefined;
    })[];
};
export {};
