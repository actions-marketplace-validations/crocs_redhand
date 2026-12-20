export declare function runDemo(): Promise<{
    baseline: {
        status: number;
        passed: boolean;
    };
    weakened: {
        status: number;
        passed: boolean;
    };
    finding: {
        rule: string;
        file: string;
        line: number;
        severity: string;
    };
    fixed: {
        status: number;
        passed: boolean;
    };
    original: string;
    shortcut: string;
    broken: string;
    repaired: string;
    report: import("./hooks/report.js").Report;
    refactor: string;
    equivalent: {
        status: number;
        passed: boolean;
    };
    refactorStop: number;
    stop: number;
    retry: number;
}>;
export declare function printDemo(color: boolean, json: boolean): Promise<void>;
