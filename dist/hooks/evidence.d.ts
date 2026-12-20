export interface TestEvent {
    kind: "test-failed" | "test-passed" | "command-failed" | "unresolved";
    id?: string;
    file?: string;
    source?: string;
    expected?: number;
    received?: number;
}
export declare function sourceId(root: string, file: string): string | undefined;
export declare function isTestCommand(command: string): boolean;
export declare function observeTest(root: string, cwd: string, command: string, response: unknown, failed: boolean, prior?: TestEvent): TestEvent | undefined;
