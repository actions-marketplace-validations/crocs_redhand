import { version } from "../package.js";
import path from "node:path";
import { loadConfig } from "../config.js";
import { analyzeBlastRadius } from "../engine/detectors/blastRadius.js";
import { runCheck } from "../engine/runner.js";
import { captureFolderBaseline, clearSnapshots, recordFileSnapshot } from "../engine/workspace.js";
import { formatAgentFeedback, formatTerminal } from "../format.js";
const TOOLS = [
    {
        name: "redhand_check",
        description: "Audit workspace changes for test tampering, @ts-ignore/as any muzzling, unfinished stubs, swallowed errors, broken caller imports, hallucinated packages, and leaked secrets. Works with Git diff, non-Git snapshots, or full folder scans.",
        inputSchema: {
            type: "object",
            properties: {
                cwd: { type: "string", description: "Directory to check (defaults to current working directory)." },
                mode: {
                    type: "string",
                    enum: ["auto", "git", "snapshot", "scan"],
                    description: "Comparison mode. 'auto' picks Git diff, then snapshots, then full scan.",
                },
                files: { type: "array", items: { type: "string" }, description: "Limit the comparison to these paths." },
                staged: { type: "boolean", description: "Check only the Git index." },
                baseRef: { type: "string", description: "Optional Git base ref (e.g. 'main' or 'HEAD~1')." },
                sessionId: { type: "string", description: "Use a named snapshot or a Git hook session baseline." },
                verifyPackages: {
                    type: "boolean",
                    description: "Verify newly added npm/PyPI packages against public registries.",
                },
            },
        },
    },
    {
        name: "redhand_blast_radius",
        description: "Inspect exported symbols of a file and list every file in the project that imports it, before refactoring or renaming exports.",
        inputSchema: {
            type: "object",
            required: ["file"],
            properties: {
                file: { type: "string", description: "Relative or absolute path to the file being modified." },
                cwd: { type: "string", description: "Workspace root directory." },
            },
        },
    },
    {
        name: "redhand_snapshot",
        description: "Capture or clear a local baseline snapshot for a non-Git folder so redhand_check can diff exact edits without Git.",
        inputSchema: {
            type: "object",
            properties: {
                cwd: { type: "string", description: "Workspace folder path." },
                file: { type: "string", description: "Optional single file to snapshot; omit to snapshot whole folder." },
                clear: { type: "boolean", description: "Clear stored snapshots instead of capturing." },
                sessionId: { type: "string", description: "Optional session key." },
            },
        },
    },
    {
        name: "redhand_scan",
        description: "Run a full static integrity scan across a directory or explicit list of files without requiring Git history.",
        inputSchema: {
            type: "object",
            properties: {
                cwd: { type: "string", description: "Workspace folder path." },
                files: {
                    type: "array",
                    items: { type: "string" },
                    description: "Optional list of specific files to scan.",
                },
                verifyPackages: { type: "boolean", description: "Check packages against npm/PyPI registries." },
            },
        },
    },
];
export async function handleMcpRequest(req) {
    // Notifications have no id and expect no reply.
    if (req.id === undefined) {
        return null;
    }
    const id = req.id;
    if (req.method === "initialize") {
        const requestedVersion = typeof req.params?.protocolVersion === "string"
            ? req.params.protocolVersion
            : "2024-11-05";
        return {
            jsonrpc: "2.0",
            id,
            result: {
                protocolVersion: requestedVersion,
                capabilities: { tools: {} },
                serverInfo: { name: "redhand", version },
            },
        };
    }
    if (req.method === "ping") {
        return { jsonrpc: "2.0", id, result: {} };
    }
    if (req.method === "tools/list") {
        return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
    }
    if (req.method === "tools/call") {
        const toolName = String(req.params?.name ?? "");
        const args = (req.params?.arguments ?? {});
        const cwd = typeof args.cwd === "string" && args.cwd ? path.resolve(args.cwd) : process.cwd();
        try {
            if (toolName === "redhand_check") {
                const mode = (typeof args.mode === "string" ? args.mode : "auto");
                const result = await runCheck({
                    cwd,
                    mode,
                    files: Array.isArray(args.files) ? args.files.filter((v) => typeof v === "string") : undefined,
                    staged: args.staged === true,
                    baseRef: typeof args.baseRef === "string" ? args.baseRef : undefined,
                    sessionId: typeof args.sessionId === "string" ? args.sessionId : undefined,
                    gitSessionScoped: Boolean(args.sessionId),
                    verifyPackages: typeof args.verifyPackages === "boolean" ? args.verifyPackages : undefined,
                    agentMode: true,
                });
                const text = result.passed
                    ? formatTerminal(result, false)
                    : `${formatTerminal(result, false)}\n\n${formatAgentFeedback(result)}`;
                return {
                    jsonrpc: "2.0",
                    id,
                    result: {
                        content: [{ type: "text", text }],
                        isError: !result.passed,
                    },
                };
            }
            if (toolName === "redhand_scan") {
                const files = Array.isArray(args.files)
                    ? args.files.filter((x) => typeof x === "string")
                    : undefined;
                const result = await runCheck({
                    cwd,
                    mode: "scan",
                    files,
                    verifyPackages: typeof args.verifyPackages === "boolean" ? args.verifyPackages : undefined,
                });
                return {
                    jsonrpc: "2.0",
                    id,
                    result: {
                        content: [{ type: "text", text: formatTerminal(result, false) }],
                        isError: !result.passed,
                    },
                };
            }
            if (toolName === "redhand_blast_radius") {
                const target = typeof args.file === "string" ? args.file : "";
                if (!target) {
                    return {
                        jsonrpc: "2.0",
                        id,
                        error: { code: -32602, message: "Missing required argument: file" },
                    };
                }
                const rel = path.isAbsolute(target) ? path.relative(cwd, target) : target;
                const report = analyzeBlastRadius(cwd, rel, loadConfig(cwd));
                const lines = [
                    `Target: ${report.target}`,
                    `Exports (${report.exports.length}): ${report.exports.map((e) => (e.minArity !== undefined ? `${e.name}(${e.minArity}+ args)` : e.name)).join(", ") || "none"}`,
                    `Dependent files (${report.dependents.length}):`,
                    ...report.dependents.map((d) => `- ${d.file}:${d.line}${d.importedSymbols.length > 0 ? ` [${d.importedSymbols.join(", ")}]` : ""}`),
                ];
                return {
                    jsonrpc: "2.0",
                    id,
                    result: { content: [{ type: "text", text: lines.join("\n") }] },
                };
            }
            if (toolName === "redhand_snapshot") {
                const sessionId = typeof args.sessionId === "string" ? args.sessionId : undefined;
                if (args.clear === true) {
                    clearSnapshots(cwd, sessionId);
                    return {
                        jsonrpc: "2.0",
                        id,
                        result: { content: [{ type: "text", text: `Cleared snapshots for ${cwd}` }] },
                    };
                }
                const config = loadConfig(cwd);
                if (typeof args.file === "string" && args.file) {
                    const captured = recordFileSnapshot(cwd, args.file, config, sessionId);
                    return {
                        jsonrpc: "2.0",
                        id,
                        result: {
                            content: [
                                {
                                    type: "text",
                                    text: captured
                                        ? `Captured baseline snapshot for ${args.file}`
                                        : `Snapshot already exists or path ignored: ${args.file}`,
                                },
                            ],
                        },
                    };
                }
                const count = captureFolderBaseline(cwd, config, sessionId);
                return {
                    jsonrpc: "2.0",
                    id,
                    result: {
                        content: [{ type: "text", text: `Captured baseline snapshot for ${count} file(s) in ${cwd}` }],
                    },
                };
            }
            return {
                jsonrpc: "2.0",
                id,
                error: { code: -32601, message: `Unknown tool: ${toolName}` },
            };
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return {
                jsonrpc: "2.0",
                id,
                result: { content: [{ type: "text", text: `Error: ${msg}` }], isError: true },
            };
        }
    }
    return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${req.method}` },
    };
}
export function startMcpServer() {
    let buffer = Buffer.alloc(0);
    let framing = null;
    function send(response) {
        const json = JSON.stringify(response);
        if (framing === "content-length") {
            const byteLen = Buffer.byteLength(json, "utf8");
            process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
        }
        else {
            process.stdout.write(`${json}\n`);
        }
    }
    async function dispatch(rawJson) {
        let req;
        try {
            req = JSON.parse(rawJson);
        }
        catch {
            return;
        }
        const res = await handleMcpRequest(req);
        if (res)
            send(res);
    }
    function drain() {
        while (buffer.length > 0) {
            if (framing === null) {
                const preview = buffer.toString("utf8", 0, Math.min(buffer.length, 32));
                if (/^Content-Length:/i.test(preview)) {
                    framing = "content-length";
                }
                else if (preview.trimStart().startsWith("{")) {
                    framing = "ndjson";
                }
                else if (buffer.includes(10)) {
                    const nl = buffer.indexOf(10);
                    buffer = buffer.subarray(nl + 1);
                    continue;
                }
                else {
                    return;
                }
            }
            if (framing === "content-length") {
                const sep = buffer.indexOf("\r\n\r\n");
                if (sep === -1)
                    return;
                const header = buffer.subarray(0, sep).toString("utf8");
                const m = header.match(/Content-Length:\s*(\d+)/i);
                if (!m?.[1]) {
                    buffer = buffer.subarray(sep + 4);
                    continue;
                }
                const len = Number.parseInt(m[1], 10);
                const total = sep + 4 + len;
                if (buffer.length < total)
                    return;
                const body = buffer.subarray(sep + 4, total).toString("utf8");
                buffer = buffer.subarray(total);
                void dispatch(body);
            }
            else {
                const nl = buffer.indexOf(10);
                if (nl === -1)
                    return;
                const line = buffer.subarray(0, nl).toString("utf8").trim();
                buffer = buffer.subarray(nl + 1);
                if (line)
                    void dispatch(line);
            }
        }
    }
    process.stdin.on("data", (chunk) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
        buffer = Buffer.concat([buffer, buf]);
        drain();
    });
    process.stdin.resume();
}
