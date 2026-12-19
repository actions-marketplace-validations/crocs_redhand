import { splitLines } from "../diff.js";
const CODE_LANGS = new Set(["ts", "js", "py", "go", "rs"]);
const UNIMPLEMENTED_RE = [
    /throw\s+new\s+Error\s*\(\s*['"`][^'"`]*(?:not\s+implemented|unimplemented|todo|placeholder|stub)[^'"`]*['"`]\s*\)/i,
    /\braise\s+NotImplementedError\b/,
    /\btodo!\s*\(/,
    /\bunimplemented!\s*\(/,
    /\bpanic\s*\(\s*['"`][^'"`]*not\s+implemented[^'"`]*['"`]\s*\)/i,
];
const CRITICAL_TODO_RE = /(?:\/\/|#|\/\*)\s*(?:TODO|FIXME|XXX|PLACEHOLDER)\b[^\n]*(?:implement|stub|replace|mock|fake|hardcod|later|fix\s+this|wire\s+up)/i;
const GENERIC_TODO_RE = /(?:\/\/|#|\/\*)\s*(?:TODO|FIXME|XXX)\b[:\s]/;
const SINGLE_LINE_EMPTY_CATCH_RE = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\/[^\n]*)?\s*\}|\.catch\s*\(\s*(?:\([^)]*\)|[a-zA-Z_$][\w$]*)?\s*=>\s*\{\s*\}\s*\)/;
const HARDCODED_MOCK_RE = /\b(?:const|let|var)\s+(?:mock|fake|dummy|stub)[A-Z][A-Za-z0-9_]*\s*=/;
function isMultilineEmptyCatch(allLines, zeroBasedIdx) {
    const line = allLines[zeroBasedIdx] ?? "";
    if (!/\bcatch\s*(?:\([^)]*\))?\s*\{\s*$/.test(line))
        return false;
    for (let i = zeroBasedIdx + 1; i < Math.min(allLines.length, zeroBasedIdx + 5); i++) {
        const next = (allLines[i] ?? "").trim();
        if (!next || next.startsWith("//") || next.startsWith("/*") || next.startsWith("*")) {
            continue;
        }
        return next === "}";
    }
    return false;
}
function isPythonSwallowedExcept(allLines, zeroBasedIdx) {
    const line = allLines[zeroBasedIdx] ?? "";
    if (/^\s*except(?:\s+[^:]+)?:\s*(?:pass|\.\.\.)\s*(?:#.*)?$/.test(line)) {
        return true;
    }
    if (!/^\s*except(?:\s+[^:]+)?:\s*(?:#.*)?$/.test(line))
        return false;
    const baseIndent = line.search(/\S/);
    for (let i = zeroBasedIdx + 1; i < Math.min(allLines.length, zeroBasedIdx + 4); i++) {
        const next = allLines[i] ?? "";
        const trimmed = next.trim();
        if (!trimmed || trimmed.startsWith("#"))
            continue;
        const indent = next.search(/\S/);
        if (indent <= baseIndent)
            return false;
        return /^(?:pass|\.\.\.)\s*(?:#.*)?$/.test(trimmed);
    }
    return false;
}
export function detectHollowStubs(change) {
    if (change.status === "deleted" || change.isTest || !CODE_LANGS.has(change.language)) {
        return [];
    }
    const findings = [];
    const allLines = splitLines(change.after);
    for (const { line, text } of change.addedLines) {
        const trimmed = text.trim();
        if (!trimmed)
            continue;
        if (UNIMPLEMENTED_RE.some((re) => re.test(trimmed))) {
            findings.push({
                detector: "hollow-stubs",
                rule: "unimplemented-stub",
                severity: "error",
                file: change.path,
                line,
                message: "Unimplemented placeholder stub left in production code.",
                snippet: trimmed,
                suggestion: "Implement the real logic instead of throwing or panicking with a stub.",
            });
        }
        if (CRITICAL_TODO_RE.test(trimmed)) {
            findings.push({
                detector: "hollow-stubs",
                rule: "unfinished-placeholder",
                severity: "error",
                file: change.path,
                line,
                message: "Unfinished implementation marker (TODO/placeholder/mock) left in production code.",
                snippet: trimmed,
                suggestion: "Finish the implementation before claiming the task is complete.",
            });
        }
        else if (GENERIC_TODO_RE.test(trimmed)) {
            findings.push({
                detector: "hollow-stubs",
                rule: "todo-comment",
                severity: "warn",
                file: change.path,
                line,
                message: "New TODO/FIXME comment introduced in production code.",
                snippet: trimmed,
                suggestion: "Complete the remaining work or track it explicitly outside the diff.",
            });
        }
        if (HARDCODED_MOCK_RE.test(trimmed)) {
            findings.push({
                detector: "hollow-stubs",
                rule: "hardcoded-mock-in-src",
                severity: "warn",
                file: change.path,
                line,
                message: "Hardcoded mock/dummy data variable added inside production source code.",
                snippet: trimmed,
                suggestion: "Move mocks into test fixtures and wire real data flow in production code.",
            });
        }
    }
    // A handler can become empty even if its header stays unchanged. Pair unchanged
    // lines with their old positions so pre-existing empty handlers stay out of scope.
    const python = change.language === "py";
    if (python || change.language === "js" || change.language === "ts") {
        const empty = (lines, i) => python
            ? isPythonSwallowedExcept(lines, i)
            : SINGLE_LINE_EMPTY_CATCH_RE.test(lines[i] ?? "") || isMultilineEmptyCatch(lines, i);
        const old = splitLines(change.before ?? "");
        const added = new Set(change.addedLines.map(l => l.line));
        const removed = new Set(change.removedLines.map(l => l.line));
        let prior = 0;
        for (let i = 0; i < allLines.length; i++) {
            while (removed.has(prior + 1))
                prior++;
            const original = added.has(i + 1) ? undefined : prior++;
            if (!empty(allLines, i) || (original !== undefined && empty(old, original)))
                continue;
            findings.push({
                detector: "hollow-stubs", rule: "swallowed-error", severity: "error",
                file: change.path, line: i + 1, snippet: allLines[i].trim(),
                message: python ? "Python except block silently swallows exceptions with pass/ellipsis."
                    : "Empty catch block silently swallows errors.",
                suggestion: "Handle or propagate the exception explicitly.",
            });
        }
    }
    return findings;
}
