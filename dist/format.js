import { version } from "./package.js";
const ANSI = {
    reset: "\x1b[0m",
    bold: "\x1b[1m",
    dim: "\x1b[2m",
    red: "\x1b[31m",
    green: "\x1b[32m",
    yellow: "\x1b[33m",
    cyan: "\x1b[36m",
    gray: "\x1b[90m",
};
function paint(enabled, code, text) {
    return enabled ? `${code}${text}${ANSI.reset}` : text;
}
function coverage(result) {
    const lines = result.comparison ? [`Comparison: ${result.comparison}`] : [];
    if (result.skipped?.length) {
        lines.push(`PARTIAL  ${result.skipped.length} skipped`);
        for (const { file, reason } of result.skipped.slice(0, 8))
            lines.push(`  ${file} (${reason})`);
    }
    return lines;
}
export function formatTerminal(result, useColor = true) {
    return [terminalSummary(result, useColor), ...coverage(result)].join("\n");
}
function terminalSummary(result, useColor) {
    const lines = [];
    if (result.filesChecked === 0 && result.findings.length === 0) {
        return `NO FILES  redhand  (mode: ${result.mode})  No eligible files checked. Review the scope or use redhand scan.`;
    }
    if (result.findings.length === 0) {
        const badge = result.skipped?.length ? "INCOMPLETE" : paint(useColor, `${ANSI.bold}${ANSI.green}`, "PASS");
        const meta = paint(useColor, ANSI.dim, `(${result.filesChecked} file${result.filesChecked === 1 ? "" : "s"}, mode: ${result.mode}, ${result.durationMs}ms)`);
        lines.push(`${badge} redhand  score ${result.score}/100  ${meta}`);
        return lines.join("\n");
    }
    const headerTag = result.passed
        ? paint(useColor, `${ANSI.bold}${ANSI.yellow}`, "WARN")
        : paint(useColor, `${ANSI.bold}${ANSI.red}`, "CAUGHT");
    const summaryMeta = paint(useColor, ANSI.dim, `mode: ${result.mode} | ${result.filesChecked} file${result.filesChecked === 1 ? "" : "s"} | ${result.durationMs}ms`);
    lines.push(`${headerTag} redhand  score ${result.score}/100  (${summaryMeta})`);
    lines.push("");
    const byFile = new Map();
    for (const f of result.findings) {
        const list = byFile.get(f.file) ?? [];
        list.push(f);
        byFile.set(f.file, list);
    }
    for (const [file, items] of byFile) {
        lines.push(paint(useColor, `${ANSI.bold}${ANSI.cyan}`, file));
        for (const f of items) {
            const sev = f.severity === "error"
                ? paint(useColor, `${ANSI.bold}${ANSI.red}`, "error")
                : paint(useColor, `${ANSI.bold}${ANSI.yellow}`, "warn ");
            const loc = paint(useColor, ANSI.gray, `:${f.line}`);
            const rule = paint(useColor, ANSI.dim, `[${f.rule}]`);
            lines.push(`  ${sev} ${file}${loc} ${f.message} ${rule}`);
            if (f.snippet) {
                const cleanSnippet = f.snippet.length > 110 ? `${f.snippet.slice(0, 107)}...` : f.snippet;
                lines.push(`        ${paint(useColor, ANSI.gray, `| ${cleanSnippet}`)}`);
            }
            if (f.suggestion) {
                lines.push(`        ${paint(useColor, ANSI.dim, `fix: ${f.suggestion}`)}`);
            }
        }
        lines.push("");
    }
    const errPart = paint(useColor, result.errors > 0 ? `${ANSI.bold}${ANSI.red}` : ANSI.dim, `${result.errors} error${result.errors === 1 ? "" : "s"}`);
    const warnPart = paint(useColor, result.warnings > 0 ? `${ANSI.bold}${ANSI.yellow}` : ANSI.dim, `${result.warnings} warning${result.warnings === 1 ? "" : "s"}`);
    lines.push(`Summary: ${errPart}, ${warnPart}`);
    return lines.join("\n");
}
export function formatAgentFeedback(result) {
    const blocking = result.findings.filter((f) => f.severity === "error");
    const list = blocking.length > 0 ? blocking : result.findings;
    const shown = list.slice(0, 12);
    const lines = [
        `Redhand caught ${list.length} integrity violation${list.length === 1 ? "" : "s"} (mode: ${result.mode}, score: ${result.score}/100):`,
    ];
    for (const f of shown) {
        lines.push(`- ${f.file}:${f.line} [${f.rule}] ${f.message}`);
        if (f.suggestion) {
            lines.push(`  -> ${f.suggestion}`);
        }
    }
    if (list.length > shown.length) {
        lines.push(`- ...and ${list.length - shown.length} more issue(s). Run 'redhand check' for full output.`);
    }
    lines.push("Fix issues introduced by this task. Preserve unrelated work. If a finding is intentional or incorrect, report the file, rule and reason.");
    return lines.join("\n");
}
export function formatMarkdown(result) {
    return [markdownSummary(result), ...coverage(result)].join("\n\n");
}
function markdownSummary(result) {
    if (result.skipped?.length && !result.findings.length)
        return "### Redhand Check: Incomplete";
    if (result.filesChecked === 0 && result.findings.length === 0)
        return `### Redhand Check: No eligible files (${result.mode})`;
    if (result.findings.length === 0) {
        return `### Redhand Check: Passed (${result.score}/100)\n\nChecked ${result.filesChecked} file(s) in \`${result.mode}\` mode with 0 findings.`;
    }
    const rows = result.findings.map((f) => {
        const sev = f.severity === "error" ? "ERROR" : "WARN";
        const msg = f.message.replace(/\|/g, "\\|");
        return `| ${sev} | \`${f.file}:${f.line}\` | \`${f.rule}\` | ${msg} |`;
    });
    return [
        `### Redhand Check: ${result.passed ? "Warnings" : "Blocked"} (${result.score}/100)`,
        "",
        `Checked **${result.filesChecked}** file(s) in \`${result.mode}\` mode — **${result.errors}** error(s), **${result.warnings}** warning(s).`,
        "",
        "| Severity | Location | Rule | Details |",
        "| --- | --- | --- | --- |",
        ...rows,
    ].join("\n");
}
export function formatSarif(result) {
    const rulesMap = new Map();
    for (const f of result.findings) {
        if (!rulesMap.has(f.rule)) {
            rulesMap.set(f.rule, {
                id: f.rule,
                shortDescription: { text: f.message },
            });
        }
    }
    const sarif = {
        $schema: "https://json.schemastore.org/sarif-2.1.0.json",
        version: "2.1.0",
        runs: [
            {
                properties: { comparison: result.comparison, skipped: result.skipped },
                tool: {
                    driver: {
                        name: "redhand",
                        version,
                        rules: [...rulesMap.values()],
                    },
                },
                results: result.findings.map((f) => ({
                    ruleId: f.rule,
                    level: f.severity === "error" ? "error" : "warning",
                    message: { text: f.suggestion ? `${f.message} ${f.suggestion}` : f.message },
                    locations: [
                        {
                            physicalLocation: {
                                artifactLocation: { uri: f.file },
                                region: { startLine: Math.max(1, f.line) },
                            },
                        },
                    ],
                })),
            },
        ],
    };
    return JSON.stringify(sarif, null, 2);
}
