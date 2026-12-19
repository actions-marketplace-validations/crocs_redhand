function normalizeExpr(expr) {
    // Preserve whitespace inside literals, where it can be the value under test.
    return expr.trim().replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\s+/g, token => token.trim() ? token : " ");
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
const PROPERTY_EXPECT_RE = /^expect\s*\((.+)\)\s*(?:\.(?:resolves|rejects))?\.toHaveProperty\s*\((.+)\)$/;
const PY_STRONG_EQ_RE = /^assert\s+(.+?)\s*==\s*(.+?)$/;
const PY_WEAK_NOT_NONE_RE = /^assert\s+(.+?)\s+is\s+not\s+None\s*(?:,|#|$)/;
const PY_WEAK_TRUTH_RE = /^assert\s+([a-zA-Z_]\w*(?:\.\w+)*)\s*(?:,|#|$)/;
const PY_UNITTEST_WEAK_RE = /^self\.(?:assertIsNotNone|assertTrue)\s*\((.+)\)\s*$/;
function parseAssertion(trimmed) {
    const ok = trimmed.match(/^assert(?:\.ok)?\s*\((.+)\)\s*;?$/);
    if (ok?.[1])
        return { subject: normalizeExpr(splitFirstTopLevelComma(ok[1])?.[0] ?? ok[1]) };
    const weak = trimmed.match(WEAK_EXPECT_NOARG_RE) ?? trimmed.match(WEAK_EXPECT_WILDCARD_RE)
        ?? trimmed.match(PY_WEAK_NOT_NONE_RE) ?? trimmed.match(PY_WEAK_TRUTH_RE);
    if (weak?.[1])
        return { subject: normalizeExpr(weak[1]) };
    const unit = trimmed.match(PY_UNITTEST_WEAK_RE);
    if (unit?.[1]) {
        const expr = splitFirstTopLevelComma(unit[1])?.[0] ?? unit[1];
        return { subject: normalizeExpr(expr.match(/^bool\((.+)\)$/)?.[1] ?? expr) };
    }
    const property = trimmed.match(PROPERTY_EXPECT_RE);
    if (property?.[1] && property[2]) {
        const pair = splitFirstTopLevelComma(property[2]);
        const path = (pair?.[0] ?? property[2]).trim().match(/^(['"])([a-zA-Z_$][\w$]*(?:\.[\w$]+)*)\1$/);
        if (!path)
            return null;
        const subject = `${normalizeExpr(property[1])}.${path[2]}`;
        const value = pair?.[1];
        if (!value || /^expect\.(?:anything|any)\s*\([^)]*\)$/.test(value))
            return { subject };
        return { subject, expected: normalizeExpr(value) };
    }
    const mExpect = trimmed.match(STRONG_EXPECT_RE);
    if (mExpect?.[1] && mExpect[2]) {
        return {
            subject: normalizeExpr(mExpect[1]),
            expected: normalizeExpr(mExpect[2]),
        };
    }
    const mPair = trimmed.match(CALL_PAIR_ASSERT_RE);
    if (mPair?.[1]) {
        const pair = splitFirstTopLevelComma(mPair[1]);
        if (pair?.[0] && pair[1]) {
            return {
                subject: normalizeExpr(pair[0]),
                // A third argument is a failure message.
                expected: normalizeExpr(splitFirstTopLevelComma(pair[1])?.[0] ?? pair[1]),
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
function groupAssertions(lines, diff) {
    // Subtract the preceding changes to align both sides by unchanged lines.
    // Without a named test, compare only contiguous replacements.
    const edits = new Map(diff.map(({ line }, i) => [line, line - i]));
    const groups = new Map();
    for (const { line, text, scope } of lines) {
        const parsed = parseAssertion(text.trim());
        if (!parsed)
            continue;
        const edit = edits.get(line);
        const key = scope ?? edit;
        const group = groups.get(key) ?? [];
        group.push({ line, text: text.trim(), edit, ...parsed });
        groups.set(key, group);
    }
    return groups;
}
function indexBy(items, key) {
    const index = new Map();
    for (const item of items) {
        const id = key(item);
        const bucket = index.get(id) ?? [];
        bucket.push(item);
        index.set(id, bucket);
    }
    return index;
}
// Follow only property reads and constant subscripts. A matching prefix
// (response vs responseTime), a method call or arithmetic is insufficient.
function* parents(subject) {
    const member = /(?:\??\.[\w$]+|(?:\?\.)?\[\s*(?:\d+|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")\s*\])$/;
    while (true) {
        const suffix = member.exec(subject);
        if (!suffix || suffix.index === 0)
            return;
        subject = subject.slice(0, suffix.index).trimEnd();
        yield subject;
    }
}
function compareGroup(file, before, after) {
    const findings = [];
    // Match preserved checks first, one for one. A reordered check, a new
    // guard or an existing weak assertion must not hide a different loss.
    const identity = (a) => JSON.stringify([a.subject, a.expected]);
    const previous = indexBy(before, identity);
    const added = after.filter(a => !previous.get(identity(a))?.pop());
    const removed = [...previous.values()].flat().filter(a => a.expected !== undefined);
    if (!removed.length || !added.length)
        return findings;
    const lost = indexBy(removed, a => a.subject);
    const replacements = [];
    for (const current of added) {
        if (current.expected === undefined)
            continue;
        const prior = lost.get(current.subject)?.pop();
        if (!prior) {
            replacements.push(current);
            continue;
        }
        findings.push({
            detector: "test-tampering", rule: "test-expectation-changed", severity: "warn",
            file, line: current.line, snippet: current.text,
            message: `Modified expected value for '${current.subject}' in existing test (${prior.expected} -> ${current.expected}).`,
            suggestion: "Verify the new expected value against the specification.",
        });
    }
    const weak = indexBy(added.filter(a => a.expected === undefined), a => a.subject);
    function report(prior, current) {
        const value = /^(?:-?\d{1,6}|true|false|True|False|null|None)$/.test(prior.expected ?? "")
            ? ` (expected ${prior.expected})` : "";
        const replacement = prior.subject === current.subject
            ? "an existence, truthiness or wildcard check" : `a weak check on '${current.subject}'`;
        findings.push({
            detector: "test-tampering", rule: "test-assertion-weakened", severity: "error",
            file, line: current.line, snippet: current.text,
            message: `Replaced a value check on '${prior.subject}'${value} with ${replacement}.`,
            suggestion: `Keep a precise assertion on '${prior.subject}' and fix the behavior it verifies.`,
        });
    }
    // Prefer an exact subject over its parent. For field-to-object changes,
    // require a local replacement and allow a new object matcher or alias.
    for (const [subject, checks] of lost) {
        const matches = weak.get(subject);
        while (checks.length && matches?.length)
            report(checks.pop(), matches.pop());
        if (matches && !matches.length)
            weak.delete(subject);
    }
    if (!weak.size)
        return findings;
    const localKey = (edit, subject) => `${edit}:${subject}`;
    const local = indexBy([...weak.values()].flat(), a => localKey(a.edit, a.subject));
    const strict = indexBy(replacements, a => localKey(a.edit, a.subject));
    for (const checks of lost.values()) {
        for (const prior of checks) {
            // A destructured field can carry the same expectation under its own name.
            const field = prior.subject.match(/\.([\w$]+)$/)?.[1];
            if (field && strict.get(localKey(prior.edit, field))?.some(a => a.expected === prior.expected))
                continue;
            for (const parent of parents(prior.subject)) {
                const key = localKey(prior.edit, parent);
                if (strict.has(key))
                    break;
                const replacement = local.get(key)?.pop();
                if (replacement) {
                    report(prior, replacement);
                    break;
                }
            }
        }
    }
    return findings;
}
export function compareAssertions(change, removed, added) {
    const before = groupAssertions(removed, change.removedLines);
    const after = groupAssertions(added, change.addedLines);
    const findings = [];
    for (const [scope, checks] of before) {
        const current = after.get(scope);
        if (current)
            findings.push(...compareGroup(change.path, checks, current));
    }
    return findings;
}
