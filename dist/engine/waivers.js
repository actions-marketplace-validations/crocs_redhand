import path from "node:path";
import { splitLines } from "./diff.js";
function maskLiteral(match) {
    if (match.length <= 2)
        return match;
    return `${match[0]}${" ".repeat(match.length - 2)}${match[match.length - 1]}`;
}
function maskStrings(line) {
    return line
        .replace(/'(?:\\.|[^'\\])*'/g, maskLiteral)
        .replace(/"(?:\\.|[^"\\])*"/g, maskLiteral)
        .replace(/`(?:\\.|[^`\\])*`/g, maskLiteral);
}
function splitCodeAndComment(line, lang) {
    const masked = maskStrings(line);
    if (lang === "py" || lang === "toml") {
        const idx = masked.indexOf("#");
        if (idx === -1)
            return { code: masked, comment: "" };
        return { code: masked.slice(0, idx), comment: line.slice(idx) };
    }
    const slashIdx = masked.indexOf("//");
    const blockIdx = masked.indexOf("/*");
    let idx = -1;
    if (slashIdx !== -1 && blockIdx !== -1)
        idx = Math.min(slashIdx, blockIdx);
    else
        idx = slashIdx !== -1 ? slashIdx : blockIdx;
    if (idx === -1)
        return { code: masked, comment: "" };
    return { code: masked.slice(0, idx), comment: line.slice(idx) };
}
function isValidIsoDate(iso) {
    const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m)
        return false;
    const year = Number.parseInt(m[1], 10);
    const month = Number.parseInt(m[2], 10);
    const day = Number.parseInt(m[3], 10);
    if (month < 1 || month > 12 || day < 1 || day > 31)
        return false;
    const dt = new Date(Date.UTC(year, month - 1, day));
    return (dt.getUTCFullYear() === year &&
        dt.getUTCMonth() === month - 1 &&
        dt.getUTCDate() === day);
}
const WAIVER_ANCHOR_RE = /^(?:\/\/+|#+|\/\*+)\s*redhand-allow\b(.*)$/i;
const WAIVER_BODY_RE = /^\(\s*([^)]+?)\s*\)\s*:\s*(.+?)\s+until\s+(\d{4}-\d{2}-\d{2})\s*$/i;
const RULE_ID_RE = /^[a-z][a-z0-9-]*$/;
export function parseWaiverDirective(comment, todayIso) {
    const trimmed = comment.trim();
    const anchor = trimmed.match(WAIVER_ANCHOR_RE);
    if (!anchor)
        return null;
    const rest = (anchor[1] ?? "").replace(/\*\/\s*$/, "").trim();
    const body = rest.match(WAIVER_BODY_RE);
    if (!body?.[1] || !body[2] || !body[3]) {
        return { kind: "invalid" };
    }
    const rules = body[1]
        .split(",")
        .map((r) => r.trim().toLowerCase())
        .filter(Boolean);
    if (rules.length === 0 ||
        rules.some((r) => r === "all" || r === "*" || !RULE_ID_RE.test(r))) {
        return { kind: "invalid" };
    }
    const reason = body[2].trim();
    if (reason.length < 4) {
        return { kind: "invalid" };
    }
    const until = body[3];
    if (!isValidIsoDate(until)) {
        return { kind: "invalid" };
    }
    const sortedRules = [...new Set(rules)].sort();
    const normalizedKey = `${sortedRules.join(",")}::${reason.replace(/\s+/g, " ")}::${until}`;
    if (until < todayIso) {
        return { kind: "expired", rules: sortedRules, reason, until, normalizedKey };
    }
    return { kind: "valid", rules: sortedRules, reason, until, normalizedKey };
}
function collectPreExistingWaiverCounts(beforeContent, lang, todayIso) {
    const counts = new Map();
    if (!beforeContent)
        return counts;
    for (const rawLine of splitLines(beforeContent)) {
        const { comment } = splitCodeAndComment(rawLine, lang);
        if (!comment)
            continue;
        const parsed = parseWaiverDirective(comment, todayIso);
        if (parsed && (parsed.kind === "valid" || parsed.kind === "expired")) {
            counts.set(parsed.normalizedKey, (counts.get(parsed.normalizedKey) ?? 0) + 1);
        }
    }
    return counts;
}
function isCommentOrDecoratorOnly(line, lang) {
    const t = line.trim();
    if (!t)
        return false;
    if (t.startsWith("//") || t.startsWith("/*") || t.startsWith("*"))
        return true;
    if ((lang === "py" || lang === "toml") && t.startsWith("#"))
        return true;
    if (lang === "py" && t.startsWith("@"))
        return true;
    if (lang === "rs" && t.startsWith("#["))
        return true;
    return false;
}
export function applyWaivers(changes, findings, options = {}) {
    const agentMode = options.agentMode ?? false;
    const todayIso = options.todayIso ?? new Date().toISOString().slice(0, 10);
    // file -> line -> Set<rule>
    const covered = new Map();
    const waiverFindings = [];
    function allowRuleOnLine(file, lineNumber, rule) {
        let byLine = covered.get(file);
        if (!byLine) {
            byLine = new Map();
            covered.set(file, byLine);
        }
        let set = byLine.get(lineNumber);
        if (!set) {
            set = new Set();
            byLine.set(lineNumber, set);
        }
        set.add(rule);
    }
    for (const change of changes) {
        if (change.status === "deleted")
            continue;
        if (path.extname(change.path).toLowerCase() === ".md")
            continue;
        const beforeCounts = collectPreExistingWaiverCounts(change.before, change.language, todayIso);
        const addedLineSet = new Set(change.addedLines.map((l) => l.line));
        const lines = splitLines(change.after);
        for (let idx = 0; idx < lines.length; idx++) {
            const lineNum = idx + 1;
            const rawLine = lines[idx] ?? "";
            const { code, comment } = splitCodeAndComment(rawLine, change.language);
            if (!comment)
                continue;
            const parsed = parseWaiverDirective(comment, todayIso);
            if (!parsed)
                continue;
            let isNewlyAdded = false;
            if (change.status !== "scanned" && addedLineSet.has(lineNum)) {
                if (parsed.kind === "valid" || parsed.kind === "expired") {
                    const prev = beforeCounts.get(parsed.normalizedKey) ?? 0;
                    if (prev > 0) {
                        beforeCounts.set(parsed.normalizedKey, prev - 1);
                        isNewlyAdded = false;
                    }
                    else {
                        isNewlyAdded = true;
                    }
                }
                else {
                    isNewlyAdded = true;
                }
            }
            if (agentMode && isNewlyAdded) {
                waiverFindings.push({
                    detector: "waiver",
                    rule: "agent-self-waiver",
                    severity: "error",
                    file: change.path,
                    line: lineNum,
                    message: "Agents cannot grant their own 'redhand-allow' waivers during an automated turn.",
                    snippet: rawLine.trim(),
                    suggestion: "Fix the underlying violation instead of adding a waiver, or ask the developer to add the waiver manually.",
                });
                continue;
            }
            if (parsed.kind === "invalid") {
                if (change.status === "scanned" || addedLineSet.has(lineNum)) {
                    waiverFindings.push({
                        detector: "waiver",
                        rule: "waiver-invalid",
                        severity: "error",
                        file: change.path,
                        line: lineNum,
                        message: "Invalid redhand-allow waiver: must specify explicit rule(s), written reason, and 'until YYYY-MM-DD' expiry date.",
                        snippet: rawLine.trim(),
                        suggestion: "Use format: // redhand-allow(ts-ignore): <clear reason> until YYYY-MM-DD",
                    });
                }
                continue;
            }
            if (parsed.kind === "expired") {
                if (!agentMode || isNewlyAdded) {
                    waiverFindings.push({
                        detector: "waiver",
                        rule: "waiver-expired",
                        severity: "error",
                        file: change.path,
                        line: lineNum,
                        message: `Waiver for '${parsed.rules.join(", ")}' expired on ${parsed.until} (${parsed.reason}).`,
                        snippet: rawLine.trim(),
                        suggestion: "Remove the underlying workaround now that the waiver expired, or review and renew the expiry date.",
                    });
                }
                continue;
            }
            // Valid waiver: apply to inline code on same line, or to next line (+ following line if next is comment/decorator).
            const hasInlineCode = code.trim().length > 0;
            if (hasInlineCode) {
                for (const r of parsed.rules) {
                    allowRuleOnLine(change.path, lineNum, r);
                }
            }
            else {
                const nextLine = lines[idx + 1];
                if (nextLine !== undefined) {
                    for (const r of parsed.rules) {
                        allowRuleOnLine(change.path, lineNum + 1, r);
                    }
                    if (isCommentOrDecoratorOnly(nextLine, change.language) && lines[idx + 2] !== undefined) {
                        for (const r of parsed.rules) {
                            allowRuleOnLine(change.path, lineNum + 2, r);
                        }
                    }
                }
            }
        }
    }
    const remaining = findings.filter((f) => {
        const allowedOnLine = covered.get(f.file)?.get(f.line);
        return !(allowedOnLine && allowedOnLine.has(f.rule));
    });
    return [...remaining, ...waiverFindings];
}
