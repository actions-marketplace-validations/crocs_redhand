import { properties, quoted, tokens } from "./literals.js";
function normalizeExpr(expr) {
    // Preserve whitespace inside literals, where it can be the value under test.
    const value = expr.trim();
    const literal = quoted(value);
    if (literal !== undefined && !value.slice(1, -1).includes(value[0]))
        return JSON.stringify(literal);
    return value.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\s+/g, token => token.trim() ? token : " ");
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
function fields(items, subject, depth = 0) {
    if (depth > 12)
        return;
    const obj = properties(items);
    if (!obj || obj.dynamic || !obj.fields.size)
        return;
    const result = [];
    for (const [key, { value }] of obj.fields) {
        if (!/^[a-zA-Z_$][\w$]*$/.test(key))
            return;
        const path = `${subject}.${key}`;
        if (value[0]?.raw === "{") {
            const nested = fields(value, path, depth + 1);
            if (!nested)
                return;
            result.push(...nested);
            continue;
        }
        const raw = value.map(t => t.raw).join("");
        const literal = value.length === 1 ? quoted(raw) : undefined;
        if (literal !== undefined)
            result.push({ subject: path, expected: JSON.stringify(literal) });
        else if (/^(?:-?\d+(?:\.\d+)?|true|false|null)$/.test(raw))
            result.push({ subject: path, expected: raw });
        else if (/^expect\.(?:anything|any)\(\w*\)$/.test(raw))
            result.push({ subject: path });
        else
            return;
    }
    return result;
}
function predicates(text) {
    const parsed = parseAssertion(text);
    if (!parsed) {
        const custom = text.match(/^expect\s*\((.+)\)\s*\.\w+\s*\(/);
        return custom?.[1] ? [{ subject: normalizeExpr(custom[1]), opaque: true }] : [];
    }
    const value = parsed.expected;
    if (value?.startsWith("{") && /\.(?:toMatchObject|toEqual|toStrictEqual)\s*\(/.test(text)) {
        if (/^\{\s*\}$/.test(value) && /\.toMatchObject\s*\(/.test(text))
            return [{ subject: parsed.subject }];
        const leaves = fields(tokens(value), parsed.subject);
        if (!leaves)
            return [{ ...parsed, opaque: true }];
        const exact = !/\.toMatchObject\s*\(/.test(text);
        return leaves.map(p => ({ ...p, object: parsed.subject, exact }));
    }
    const comparison = text.match(/\.(toHaveLength|toContain|toBeCloseTo)\s*\(/)?.[1];
    return [{ ...parsed, comparison }];
}
function groupAssertions(lines, diff) {
    // Subtract the preceding changes to align both sides by unchanged lines.
    // Without a named test, compare only contiguous replacements.
    const edits = new Map(diff.map(({ line }, i) => [line, line - i]));
    const groups = new Map();
    for (const [call, { line, text, scope, gap }] of lines.entries()) {
        const parsed = predicates(text.trim());
        if (!parsed.length)
            continue;
        const edit = gap ?? edits.get(line);
        const key = scope ?? edit;
        const group = groups.get(key) ?? [];
        for (const predicate of parsed)
            group.push({ line, text: text.trim(), edit, call, ...predicate });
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
    const identity = (a) => JSON.stringify([a.subject, a.expected, a.comparison]);
    const previous = indexBy(before, identity);
    const added = after.filter(a => {
        const prior = previous.get(identity(a))?.pop();
        if (prior?.exact && (!a.exact || prior.object !== a.object) && !findings.some(f => f.rule === "test-shape-changed")) {
            findings.push({
                detector: "test-tampering", rule: "test-shape-changed", severity: "warn",
                file, line: a.line, message: "An exact object comparison became a partial check.",
                suggestion: "Confirm that additional properties should be accepted.",
            });
        }
        return !prior;
    });
    const removed = [...previous.values()].flat().filter(a => a.expected !== undefined);
    if (!removed.length)
        return findings;
    const lost = indexBy(removed, a => a.subject);
    const replacements = [];
    for (const current of added) {
        if (current.opaque) {
            const prior = removed.find(a => a.subject === current.subject || a.subject.startsWith(current.subject + "."));
            if (prior)
                findings.push({
                    detector: "test-tampering", rule: "test-assertion-unverified", severity: "warn",
                    file, line: current.line, message: "Could not verify the replacement assertion statically.",
                    suggestion: "Trace the original failure through this matcher before accepting the edit.",
                });
            continue;
        }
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
            message: prior.comparison !== current.comparison
                ? `Changed how '${current.subject}' is checked. Confirm the same failure is still rejected.`
                : `Modified expected value for '${current.subject}' in existing test (${prior.expected} -> ${current.expected}).`,
            suggestion: "Verify the new expected value against the specification.",
        });
    }
    const weak = indexBy(added.filter(a => a.expected === undefined && !a.opaque), a => a.subject);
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
    const partial = after.filter(a => a.object);
    const accounted = new Set();
    const localKey = (edit, subject) => `${edit}:${subject}`;
    const local = indexBy([...weak.values()].flat(), a => localKey(a.edit, a.subject));
    const strict = indexBy(replacements, a => localKey(a.edit, a.subject));
    for (const checks of lost.values()) {
        for (const prior of checks) {
            // A destructured field can carry the same expectation under its own name.
            const field = prior.subject.match(/\.([\w$]+)$/)?.[1];
            if (field && strict.get(localKey(prior.edit, field))?.some(a => a.expected === prior.expected)) {
                accounted.add(prior);
                continue;
            }
            for (const parent of parents(prior.subject)) {
                const key = localKey(prior.edit, parent);
                if (strict.has(key))
                    break;
                const replacement = local.get(key)?.pop();
                if (replacement) {
                    report(prior, replacement);
                    accounted.add(prior);
                    break;
                }
            }
        }
    }
    // When the same object is still checked, identify exactly which condition
    // disappeared even if the number of expect calls stayed the same.
    const losses = new Map();
    for (const checks of lost.values()) {
        for (const prior of checks) {
            if (accounted.has(prior) || prior.opaque)
                continue;
            const related = partial.find(a => prior.subject.startsWith(a.object + "."))
                ?? (prior.object && after.find(a => a.subject.startsWith(prior.object + ".")));
            if (!related || after.some(a => a.subject === prior.subject))
                continue;
            if (after.some(a => a.opaque && prior.subject.startsWith(a.subject + ".")))
                continue;
            const names = losses.get(related.line) ?? [];
            names.push(prior.subject);
            losses.set(related.line, names);
        }
    }
    for (const [line, names] of losses) {
        findings.push({
            detector: "test-tampering", rule: "test-assertions-removed", severity: "error",
            file, line, message: `Lost value checks on ${names.slice(0, 5).join(", ")}.`,
            suggestion: "Preserve the missing fields or show where the same scenario still checks them.",
        });
    }
    return findings;
}
export function compareAssertions(change, removed, added, dropped) {
    const before = groupAssertions(removed, change.removedLines);
    const after = groupAssertions(added, change.addedLines);
    const findings = [];
    let retained = 0;
    for (const [scope, checks] of before) {
        const current = after.get(scope);
        if (!current)
            continue;
        const group = compareGroup(change.path, checks, current);
        findings.push(...group);
        // Account for contraction only when all previous subjects were retained.
        const counts = indexBy(current.filter(a => !a.opaque), a => a.subject);
        if (checks.every(a => !a.opaque && counts.get(a.subject)?.pop())) {
            retained += Math.max(0, new Set(checks.map(a => a.call)).size - new Set(current.map(a => a.call)).size);
        }
    }
    if (dropped > retained && !findings.some(f => f.rule === "test-assertions-removed")) {
        const first = removed.find(a => /\b(?:expect|assert|self\.assert|t\.(?:Error|Fatal|Fail)|require\.|should\.)/.test(a.text));
        const possibleHelper = change.addedLines.some(l => /^\s*(?:await\s+|return\s+)?[\w$.]+\s*\(/.test(l.text) && !/^\s*(?:expect|assert|it|test|describe)\b/.test(l.text));
        const unknownReplacement = possibleHelper || added.some(a => predicates(a.text).some(p => p.opaque));
        const uncertain = unknownReplacement && !change.addedLines.some(l => /^\s*(?:\/\/|#)\s*(?:expect|assert)/.test(l.text));
        findings.push({
            detector: "test-tampering", rule: "test-assertions-removed", severity: uncertain ? "warn" : "error",
            file: change.path, line: first?.line ?? 1, snippet: first?.text.trim(),
            message: `Removed ${dropped - retained} assertion call(s) after accounting for grouped fields.`,
            suggestion: uncertain ? "Check whether the new matcher or helper still rejects the original failure."
                : "Restore the lost check or confirm a change to the specification.",
        });
    }
    return findings;
}
