export declare const stable: RegExp;
export declare const stateDir: () => string;
export declare const digest: (data: Buffer | string) => string;
export declare const releaseDir: (v: string) => string;
export declare function compareVersions(a: string, b: string): number;
export declare function atomicJson(file: string, data: unknown): void;
export declare function latestVersion(): Promise<string>;
export declare function notification(current: string, lookup?: typeof latestVersion): Promise<{
    current: string;
    status: string;
    latest?: undefined;
    cached?: undefined;
} | {
    current: string;
    latest: string | undefined;
    status: string;
    cached: boolean;
}>;
export declare function verifyDigest(bytes: Buffer, sums: string): void;
export declare function downloadRelease(v: string, stage: string): Promise<string>;
