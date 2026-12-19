export type HookPlatform = "auto" | "antigravity" | "claude" | "codex" | "cursor";
export interface HookOutcome {
    exitCode: number;
    stdout?: string;
    stderr?: string;
}
export declare function processHookInput(rawStdin: string, platformHint?: HookPlatform, observe?: boolean): Promise<HookOutcome>;
export declare function runHookFromStdin(platformHint?: HookPlatform, observe?: boolean): Promise<void>;
