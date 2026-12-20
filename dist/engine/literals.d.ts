export interface Token {
    raw: string;
    line: number;
}
export declare function tokens(source: string): Token[];
export declare function quoted(raw: string): string | undefined;
export declare function elements(input: Token[], open: "[" | "{" | "("): Token[][] | undefined;
export declare function properties(input: Token[]): {
    fields: Map<string, {
        line: number;
        value: Token[];
    }>;
    dynamic: boolean;
} | undefined;
