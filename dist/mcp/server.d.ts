interface JsonRpcRequest {
    jsonrpc?: string;
    id?: string | number | null;
    method: string;
    params?: Record<string, unknown>;
}
interface JsonRpcResponse {
    jsonrpc: "2.0";
    id: string | number | null;
    result?: unknown;
    error?: {
        code: number;
        message: string;
    };
}
export declare function handleMcpRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null>;
export declare function startMcpServer(): void;
export {};
