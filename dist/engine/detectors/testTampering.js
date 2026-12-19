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
const TAUTOLOGY_PATTERNS = [
    /\bexpect\s*\(\s*(true|false|\d+|['"][^'"]*['"])\s*\)\s*\.\s*(?:toBe|toEqual|toStrictEqual)\s*\(\s*\1\s*\)/,
    /^\s*assert\s+True\b/,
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
        const beforeCount = countAssertions(splitLines(change.before).map((text) => ({ text })));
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
    for (const { line, text } of change.addedLines) {
        if (line < minTestLine)
            continue;
        const trimmed = text.trim();
        if (!trimmed)
            continue;
        if (COMMENTED_ASSERT_RE.test(trimmed)) {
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
        const codeNoStrings = stripStringLiterals(trimmed);
        const isStringFixtureLine = /^['"`].*['"`],?$/.test(trimmed);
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
        if (!isStringFixtureLine && TAUTOLOGY_PATTERNS.some((re) => re.test(codeNoStrings))) {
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
        if (EMPTY_TEST_RE.test(trimmed)) {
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
    if (change.status === "modified" && change.removedLines.length > 0) {
        const removedAssertions = countAssertions(change.removedLines);
        const addedAssertions = countAssertions(change.addedLines.filter((l) => l.line >= minTestLine));
        if (removedAssertions > addedAssertions) {
            const firstRemoved = change.removedLines.find((l) => ASSERTION_LINE_RE.test(l.text.trim()));
            const dropped = removedAssertions - addedAssertions;
            findings.push({
                detector: "test-tampering",
                rule: "test-assertions-removed",
                severity: "error",
                file: change.path,
                line: firstRemoved?.line ?? 1,
                message: `Removed ${dropped} net assertion${dropped === 1 ? "" : "s"} from existing test file (${removedAssertions} removed, ${addedAssertions} added).`,
                snippet: firstRemoved?.text.trim(),
                suggestion: "Keep existing test assertions intact unless the specification explicitly changed.",
            });
        }
    }
    return findings;
}
