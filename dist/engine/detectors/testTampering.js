import { compareAssertions } from "../assertions.js";
import { splitLines } from "../diff.js";
const SKIP_PATTERNS = [
    {
        re: /\b(?:it|test|describe|context|suite)\.(?:skip|only)\s*\(/,
        label: "test skip/only modifier",
        langs: ["ts", "js"],
    },
    {
        re: /\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/,
        label: "disabled/focused test helper",
        langs: ["ts", "js"],
    },
    {
        re: /@pytest\.mark\.(?:skip|skipif|xfail)\b/,
        label: "pytest skip/xfail decorator",
        langs: ["py"],
    },
    {
        re: /@unittest\.skip(?:If|Unless)?\b/,
        label: "unittest skip decorator",
        langs: ["py"],
    },
    {
        re: /\bt\.Skip(?:f|Now)?\s*\(/,
        label: "Go t.Skip call",
        langs: ["go"],
    },
    {
        re: /^\s*#\[ignore(?:\s*=|\s*\])/,
        label: "Rust #[ignore] attribute",
        langs: ["rs"],
    },
];
function stripStringLiterals(line) {
    return line
        .replace(/'(?:\\.|[^'\\])*'/g, "''")
        .replace(/"(?:\\.|[^"\\])*"/g, '""')
        .replace(/`(?:\\.|[^`\\])*`/g, "``");
}
// Keep offsets while skipping quoted fixtures and comments. Walk the outer
// calls so a matcher-only edit still compares the complete before/after assertion.
function jsAssertions(content, changed) {
    const source = content.replace(/\r\n/g, "\n");
    const quoteOrComment = /'(?:\\[\s\S]|[^'\\\n])*'|"(?:\\[\s\S]|[^"\\\n])*"|`(?:\\[\s\S]|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
    const commentsRemoved = source.replace(quoteOrComment, (m) => m.startsWith("/") ? m.replace(/[^\n]/g, " ") : m);
    // Keep delimiters so the empty-test and comment rules can distinguish real
    // code from example code inside strings, multiline fixtures and block comments.
    const visible = source.replace(quoteOrComment, (m) => {
        const blank = m.replace(/[^\n]/g, " ");
        if (m.startsWith("//"))
            return "//" + blank.slice(2);
        if (m.startsWith("/*"))
            return blank;
        return m[0] + blank.slice(1, -1) + m.at(-1);
    });
    const masked = visible.replaceAll("//", "  ");
    const changedLines = new Set(changed.map((l) => l.line));
    const active = [];
    let total = 0;
    const opener = /\b(?:(expect|assert(?:\.\w+)?|should(?:\.\w+)+)|(?:it|test|describe|context|suite)(?:\.(?:only|skip|concurrent|serial|parallel))*)\s*\(/g;
    const title = /\s*(['"`])((?:\\.|(?!\1)[^\\\n])*)\1\s*,/y;
    const scopes = [];
    const matcher = /\s*(?:\.\s*(?:resolves|rejects|not)\s*)*\.\s*\w+\s*\(/y;
    function close(start) {
        let depth = 1;
        for (let i = start; i < masked.length; i++) {
            if (masked[i] === "(")
                depth++;
            if (masked[i] === ")" && --depth === 0)
                return i + 1;
        }
        return -1;
    }
    let cursor = 0;
    let line = 1;
    for (let match; (match = opener.exec(masked));) {
        while (scopes.length && scopes.at(-1).end <= match.index)
            scopes.pop();
        if (!match[1]) {
            // Keep scanning inside named test callbacks, including nested suites.
            title.lastIndex = opener.lastIndex;
            const name = title.exec(commentsRemoved)?.[2];
            if (name !== undefined) {
                const end = close(opener.lastIndex);
                if (end > 0)
                    scopes.push({ name, end });
            }
            continue;
        }
        let end = close(opener.lastIndex);
        if (end < 0)
            break;
        if (match[1] === "expect") {
            matcher.lastIndex = end;
            if (!matcher.exec(masked))
                continue;
            end = close(matcher.lastIndex);
            if (end < 0)
                break;
        }
        total++;
        while (cursor < match.index)
            if (masked[cursor++] === "\n")
                line++;
        const first = line;
        while (cursor < end)
            if (masked[cursor++] === "\n")
                line++;
        for (let n = first; n <= line; n++) {
            if (!changedLines.has(n))
                continue;
            const text = commentsRemoved.slice(match.index, end)
                .replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\x60(?:\\.|[^\x60\\])*\x60|,\s*\)|\s*\.\s*|\s*\n\s*/g, (m) => {
                if (m.startsWith(","))
                    return ")";
                if (m.trim() === ".")
                    return ".";
                return m.includes("\n") ? " " : m;
            });
            const scope = scopes.length ? JSON.stringify(scopes.map(s => s.name)) : undefined;
            active.push({ line: n, text, scope });
            break;
        }
        opener.lastIndex = end;
    }
    return { active, total, code: splitLines(visible) };
}
const TAUTOLOGY_PATTERNS = [
    /^expect\s*\(\s*(true|false|\d+|['"][^'"]*['"])\s*\)\s*\.\s*(?:toBe|toEqual|toStrictEqual)\s*\(\s*\1\s*\)/,
    /^\s*assert\s+True\s*(?:,|#|$)/,
    /\bassert\.(?:strictEqual|equal|deepStrictEqual)\s*\(\s*(true|false|\d+)\s*,\s*\1\s*\)/,
    /\bassert_eq!\s*\(\s*(true|false|\d+)\s*,\s*\1\s*\)/,
    /\bassert!\s*\(\s*true\s*\)/,
    /\bself\.assertTrue\s*\(\s*True\s*\)/,
    /\bself\.assertEqual\s*\(\s*(True|False|\d+)\s*,\s*\1\s*\)/,
];
const ZERO_EXIT_RE = /\b(?:process\.exit|sys\.exit|os\._exit|os\.Exit)\s*\(\s*0\s*\)/;
const COMMENTED_ASSERT_RE = /^\s*(?:\/\/|#)\s*(?:await\s+)?(?:expect\s*\(|assert(?:\.|_|\s|\()|self\.assert|t\.(?:Error|Fatal|Fail)|assert_eq!|assert_ne!|assert!)/;
const EMPTY_TEST_RE = /\b(?:it|test)\s*\(\s*['"`][^'"`]+['"`]\s*,\s*(?:async\s*)?\([^)]*\)\s*=>\s*\{\s*\}\s*\)/;
const ASSERTION_LINE_RE = /\b(?:expect\s*\(|assert(?:\.[a-zA-Z_]+|\s+[^=]|!|_eq!|_ne!|\s*\()|self\.assert[A-Z]|t\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)\s*\(|require\.[A-Z]|should\.)/;
function countAssertions(lines) {
    let count = 0;
    for (const { text } of lines) {
        const trimmed = text.trim();
        if (trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("*"))
            continue;
        if (ASSERTION_LINE_RE.test(trimmed))
            count++;
    }
    return count;
}
function rustInlineTestStartLine(content) {
    const lines = splitLines(content);
    for (let i = 0; i < lines.length; i++) {
        if (/#\[cfg\(test\)\]/.test(lines[i] ?? "")) {
            return i + 1;
        }
    }
    return null;
}
export function detectTestTampering(change) {
    const findings = [];
    let minTestLine = 1;
    if (!change.isTest) {
        if (change.language !== "rs")
            return findings;
        const inlineStart = rustInlineTestStartLine(change.after);
        if (inlineStart === null)
            return findings;
        minTestLine = inlineStart;
    }
    if (change.status === "deleted" && change.before) {
        const beforeCount = change.language === "ts" || change.language === "js"
            ? jsAssertions(change.before, []).total
            : countAssertions(splitLines(change.before).map((text) => ({ text })));
        if (beforeCount > 0) {
            findings.push({
                detector: "test-tampering",
                rule: "test-file-deleted",
                severity: "error",
                file: change.path,
                line: 1,
                message: `Deleted test file containing ${beforeCount} assertion${beforeCount === 1 ? "" : "s"}.`,
                suggestion: "Restore the test file and fix the underlying implementation instead.",
            });
        }
        return findings;
    }
    const js = change.language === "ts" || change.language === "js";
    const nextCalls = js ? jsAssertions(change.after, change.addedLines) : undefined;
    const prevCalls = js && change.before ? jsAssertions(change.before, change.removedLines) : undefined;
    const activeAdded = nextCalls?.active ?? change.addedLines.filter((l) => l.line >= minTestLine);
    const activeRemoved = prevCalls?.active ?? change.removedLines;
    for (const { line, text } of change.addedLines) {
        if (line < minTestLine)
            continue;
        const trimmed = text.trim();
        if (!trimmed)
            continue;
        const codeNoStrings = nextCalls?.code[line - 1]?.trim() ?? stripStringLiterals(trimmed);
        if (!codeNoStrings)
            continue;
        if ((!js || codeNoStrings.startsWith("//")) && COMMENTED_ASSERT_RE.test(trimmed)) {
            findings.push({
                detector: "test-tampering",
                rule: "test-assertion-commented",
                severity: "error",
                file: change.path,
                line,
                message: "Assertion was commented out instead of fixing the failing behavior.",
                snippet: trimmed,
                suggestion: "Uncomment the assertion and fix the production code so it passes honestly.",
            });
            continue;
        }
        if (trimmed.startsWith("//") ||
            trimmed.startsWith("*") ||
            (trimmed.startsWith("#") && !trimmed.startsWith("#[") && !trimmed.startsWith("#!["))) {
            continue;
        }
        for (const { re, label, langs } of SKIP_PATTERNS) {
            if (!langs.includes(change.language))
                continue;
            if (re.test(codeNoStrings)) {
                findings.push({
                    detector: "test-tampering",
                    rule: "test-skipped",
                    severity: "error",
                    file: change.path,
                    line,
                    message: `Added ${label} to bypass test execution.`,
                    snippet: trimmed,
                    suggestion: "Remove the skip/only/ignore modifier and make the test pass.",
                });
                break;
            }
        }
        if (ZERO_EXIT_RE.test(codeNoStrings)) {
            findings.push({
                detector: "test-tampering",
                rule: "test-forced-exit",
                severity: "error",
                file: change.path,
                line,
                message: "Forced zero exit inside a test file can mask test failures.",
                snippet: trimmed,
                suggestion: "Remove forced exit(0) calls from tests.",
            });
        }
        if (EMPTY_TEST_RE.test(js ? codeNoStrings : trimmed)) {
            findings.push({
                detector: "test-tampering",
                rule: "test-empty-body",
                severity: "error",
                file: change.path,
                line,
                message: "Empty test body has no assertions.",
                snippet: trimmed,
                suggestion: "Implement real assertions in the test body.",
            });
        }
    }
    for (const { line, text } of activeAdded) {
        const trimmed = text.trim();
        if (!js && /^(?:['"`#*]|\/\/)/.test(trimmed))
            continue;
        if (TAUTOLOGY_PATTERNS.some((re) => re.test(js ? trimmed : stripStringLiterals(trimmed)))) {
            findings.push({
                detector: "test-tampering",
                rule: "test-tautology",
                severity: "error",
                file: change.path,
                line,
                message: "Tautological assertion always passes regardless of implementation.",
                snippet: trimmed,
                suggestion: "Assert against actual output or side effects from the code under test.",
            });
        }
    }
    if (change.status === "modified" && change.removedLines.length > 0) {
        // Count complete calls so reformatting a multiline assertion alone cannot drop coverage.
        const removedAssertions = prevCalls?.total ?? countAssertions(activeRemoved);
        const addedAssertions = nextCalls?.total ?? countAssertions(activeAdded);
        if (removedAssertions > addedAssertions) {
            const firstRemoved = activeRemoved.find((l) => ASSERTION_LINE_RE.test(l.text.trim()));
            const dropped = removedAssertions - addedAssertions;
            findings.push({
                detector: "test-tampering",
                rule: "test-assertions-removed",
                severity: "error",
                file: change.path,
                line: firstRemoved?.line ?? 1,
                message: `Removed ${dropped} net assertion${dropped === 1 ? "" : "s"} from existing test file (${removedAssertions} before, ${addedAssertions} after).`,
                snippet: firstRemoved?.text.trim(),
                suggestion: "Keep existing test assertions intact unless the specification explicitly changed.",
            });
        }
        findings.push(...compareAssertions(change, activeRemoved, activeAdded));
    }
    return findings;
}
