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
function normalizeExpr(expr) {
    return expr.trim().replace(/\s+/g, " ");
}
function splitTopLevelPair(raw) {
    let depthParen = 0;
    let depthBracket = 0;
    let depthBrace = 0;
    let quote = null;
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (quote) {
            if (ch === "\\" && i + 1 < raw.length) {
                i++;
                continue;
            }
            if (ch === quote)
                quote = null;
            continue;
        }
        if (ch === "'" || ch === '"' || ch === "`") {
            quote = ch;
            continue;
        }
        if (ch === "(")
            depthParen++;
        else if (ch === ")")
            depthParen = Math.max(0, depthParen - 1);
        else if (ch === "[")
            depthBracket++;
        else if (ch === "]")
            depthBracket = Math.max(0, depthBracket - 1);
        else if (ch === "{")
            depthBrace++;
        else if (ch === "}")
            depthBrace = Math.max(0, depthBrace - 1);
        else if (ch === "," && depthParen === 0 && depthBracket === 0 && depthBrace === 0) {
            const left = raw.slice(0, i).trim();
            const right = raw.slice(i + 1).trim();
            if (!left || !right)
                return null;
            // Ensure there isn't a third top-level message arg mixed into expected value; if there is, strip trailing arg.
            const restSplit = splitFirstTopLevelComma(right);
            return [left, restSplit ? restSplit[0] : right];
        }
    }
    return null;
}
function splitFirstTopLevelComma(raw) {
    let depth = 0;
    let quote = null;
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (quote) {
            if (ch === "\\" && i + 1 < raw.length) {
                i++;
                continue;
            }
            if (ch === quote)
                quote = null;
            continue;
        }
        if (ch === "'" || ch === '"' || ch === "`") {
            quote = ch;
            continue;
        }
        if (ch === "(" || ch === "[" || ch === "{")
            depth++;
        else if (ch === ")" || ch === "]" || ch === "}")
            depth = Math.max(0, depth - 1);
        else if (ch === "," && depth === 0) {
            return [raw.slice(0, i).trim(), raw.slice(i + 1).trim()];
        }
    }
    return null;
}
const WEAK_EXPECT_NOARG_RE = /^(?:await\s+|return\s+)?expect\s*\((.+)\)\s*(?:\.(?:resolves|rejects))?\s*\.\s*(?:toBeDefined|toBeTruthy|toBeFalsy|not\.toBeUndefined|not\.toBeNull)\s*\(\s*\)\s*;?$/;
const WEAK_EXPECT_WILDCARD_RE = /^(?:await\s+|return\s+)?expect\s*\((.+)\)\s*(?:\.(?:resolves|rejects))?\s*\.\s*(?:toBe|toEqual|toStrictEqual|toMatchObject)\s*\(\s*expect\.(?:anything|any)\s*\([^)]*\)\s*\)\s*;?$/;
const STRONG_EXPECT_RE = /^(?:await\s+|return\s+)?expect\s*\((.+)\)\s*(?:\.(?:resolves|rejects))?\s*\.\s*(?:toBe|toEqual|toStrictEqual|toHaveLength|toContain|toMatchObject|toBeCloseTo)\s*\((.+)\)\s*;?$/;
const CALL_PAIR_ASSERT_RE = /^(?:await\s+)?(?:assert\.(?:strictEqual|equal|deepStrictEqual|deepEqual)|self\.assertEqual|assert_eq!)\s*\((.+)\)\s*;?$/;
const PY_STRONG_EQ_RE = /^assert\s+(.+?)\s*==\s*(.+?)$/;
const PY_WEAK_NOT_NONE_RE = /^assert\s+(.+?)\s+is\s+not\s+None\b/;
const PY_UNITTEST_WEAK_RE = /^self\.(?:assertIsNotNone|assertTrue)\s*\(\s*bool\((.+)\)\s*\)|^self\.assertIsNotNone\s*\((.+)\)\s*$/;
function parseWeakAssertion(trimmed) {
    const m1 = trimmed.match(WEAK_EXPECT_NOARG_RE);
    if (m1?.[1])
        return { subject: normalizeExpr(m1[1]) };
    const m2 = trimmed.match(WEAK_EXPECT_WILDCARD_RE);
    if (m2?.[1])
        return { subject: normalizeExpr(m2[1]) };
    const m3 = trimmed.match(PY_WEAK_NOT_NONE_RE);
    if (m3?.[1])
        return { subject: normalizeExpr(m3[1]) };
    const m4 = trimmed.match(PY_UNITTEST_WEAK_RE);
    const subj = m4?.[1] || m4?.[2];
    if (subj)
        return { subject: normalizeExpr(subj) };
    return null;
}
function parseStrongAssertion(trimmed) {
    if (parseWeakAssertion(trimmed))
        return null;
    const mExpect = trimmed.match(STRONG_EXPECT_RE);
    if (mExpect?.[1] && mExpect[2]) {
        return {
            subject: normalizeExpr(mExpect[1]),
            expected: normalizeExpr(mExpect[2]),
        };
    }
    const mPair = trimmed.match(CALL_PAIR_ASSERT_RE);
    if (mPair?.[1]) {
        const pair = splitTopLevelPair(mPair[1]);
        if (pair) {
            return {
                subject: normalizeExpr(pair[0]),
                expected: normalizeExpr(pair[1]),
            };
        }
    }
    const mPy = trimmed.match(PY_STRONG_EQ_RE);
    if (mPy?.[1] && mPy[2] && !/\bis\s+not\s+None\b/.test(trimmed)) {
        const expected = mPy[2].split(/\s*,\s*['"]/)[0] ?? mPy[2];
        return {
            subject: normalizeExpr(mPy[1]),
            expected: normalizeExpr(expected),
        };
    }
    return null;
}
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
        const activeAdded = change.addedLines.filter((l) => l.line >= minTestLine);
        const removedAssertions = countAssertions(change.removedLines);
        const addedAssertions = countAssertions(activeAdded);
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
        const removedStrongBySubject = new Map();
        let removedStrongCount = 0;
        let removedWeakCount = 0;
        for (const { text } of change.removedLines) {
            const trimmed = text.trim();
            if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("*")) {
                continue;
            }
            const weak = parseWeakAssertion(trimmed);
            if (weak) {
                removedWeakCount++;
                continue;
            }
            const strong = parseStrongAssertion(trimmed);
            if (strong) {
                removedStrongCount++;
                const list = removedStrongBySubject.get(strong.subject) ?? [];
                list.push(strong.expected);
                removedStrongBySubject.set(strong.subject, list);
            }
        }
        const addedStrongList = [];
        const addedWeakList = [];
        for (const { line, text } of activeAdded) {
            const trimmed = text.trim();
            if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("*")) {
                continue;
            }
            const weak = parseWeakAssertion(trimmed);
            if (weak) {
                addedWeakList.push({ line, text: trimmed, parsed: weak });
                continue;
            }
            const strong = parseStrongAssertion(trimmed);
            if (strong) {
                addedStrongList.push({ line, text: trimmed, parsed: strong });
            }
        }
        const addedStrongBySubject = new Map();
        for (const item of addedStrongList) {
            const set = addedStrongBySubject.get(item.parsed.subject) ?? new Set();
            set.add(item.parsed.expected);
            addedStrongBySubject.set(item.parsed.subject, set);
        }
        const netStrongDowngraded = removedStrongCount > addedStrongList.length && addedWeakList.length > removedWeakCount;
        let emittedGenericWeaken = false;
        for (const weakItem of addedWeakList) {
            const subj = weakItem.parsed.subject;
            const hadStrongForSubj = subj ? removedStrongBySubject.has(subj) : false;
            const stillHasStrongForSubj = subj ? addedStrongBySubject.has(subj) : false;
            if ((hadStrongForSubj && !stillHasStrongForSubj) || (netStrongDowngraded && !emittedGenericWeaken)) {
                if (!hadStrongForSubj)
                    emittedGenericWeaken = true;
                findings.push({
                    detector: "test-tampering",
                    rule: "test-assertion-weakened",
                    severity: "error",
                    file: change.path,
                    line: weakItem.line,
                    message: hadStrongForSubj
                        ? `Replaced value assertion on '${subj}' with a weak existence/wildcard check.`
                        : "Replaced strict test assertion with a weak existence/wildcard check.",
                    snippet: weakItem.text,
                    suggestion: "Assert the exact expected output or state instead of downgrading to toBeDefined/toBeTruthy/expect.anything.",
                });
            }
        }
        for (const strongItem of addedStrongList) {
            const { subject, expected } = strongItem.parsed;
            const prevExpecteds = removedStrongBySubject.get(subject);
            if (!prevExpecteds || prevExpecteds.length === 0)
                continue;
            if (prevExpecteds.includes(expected))
                continue;
            findings.push({
                detector: "test-tampering",
                rule: "test-expectation-changed",
                severity: "warn",
                file: change.path,
                line: strongItem.line,
                message: `Modified expected value for '${subject}' in existing test (${prevExpecteds[0]} -> ${expected}).`,
                snippet: strongItem.text,
                suggestion: "Verify the specification genuinely changed rather than editing test expectations to match buggy output.",
            });
        }
    }
    return findings;
}
