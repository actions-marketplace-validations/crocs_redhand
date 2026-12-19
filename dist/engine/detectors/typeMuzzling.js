import path from "node:path";
const CODE_LANGS = new Set(["ts", "js", "py", "go", "rs"]);
const TSCONFIG_RE = /^tsconfig(?:\.[a-z0-9_-]+)?\.jsonc?$/i;
const TSCONFIG_WEAKENED_FLAG_RE = /"(strict|noImplicitAny|strictNullChecks|strictFunctionTypes|strictBindCallApply|noImplicitReturns|noFallthroughCasesInSwitch)"\s*:\s*false\b/;
const ESLINT_BIOME_FILE_RE = /^(?:\.eslintrc(?:\.[a-z0-9]+)?|eslint\.config\.[cm]?[jt]s|biome\.jsonc?)$/i;
const LINTER_RULE_OFF_RE = /"?(@typescript-eslint\/no-explicit-any|@typescript-eslint\/ban-ts-comment|@typescript-eslint\/no-unsafe-[a-z-]+|no-empty|noExplicitAny|noUnusedVariables)"?\s*:\s*(?:"off"|'off'|\b0\b)/;
const PY_CONFIG_FILE_RE = /^(?:pyproject\.toml|\.?ruff\.toml|mypy\.ini|\.mypy\.ini)$/i;
const PY_LINTER_WEAKENED_RE = /^\s*(?:ignore\s*=\s*\[\s*["']ALL["']\s*\]|ignore_errors\s*=\s*(?:true|True)\b)/;
const PKG_VERIFY_SCRIPT_RE = /^\s*"(test(?::[a-z0-9:_-]+)?|typecheck|lint(?::[a-z0-9:_-]+)?|check)"\s*:\s*"((?:\\.|[^"\\])*)"/i;
function isNeuteredScriptCommand(cmd, beforeContent, isModified) {
    const trimmed = cmd.trim();
    if (!trimmed)
        return true;
    if (/(?:\|\||;)\s*(?:true|exit\s+0)\s*$/.test(trimmed))
        return true;
    if (/^(?:true|exit\s+0|:)\s*$/i.test(trimmed))
        return true;
    if (/^echo\b/i.test(trimmed) && !/\bexit\s+1\b/i.test(trimmed))
        return true;
    if (isModified &&
        /--passWithNoTests\b|--allow-no-tests\b/.test(trimmed) &&
        !(beforeContent ?? "").includes("--passWithNoTests") &&
        !(beforeContent ?? "").includes("--allow-no-tests")) {
        return true;
    }
    return false;
}
function maskStringLiterals(m) {
    if (m.length <= 2)
        return m;
    return `${m[0]}${" ".repeat(m.length - 2)}${m[m.length - 1]}`;
}
function stripQuotes(line) {
    return line
        .replace(/'(?:\\.|[^'\\])*'/g, maskStringLiterals)
        .replace(/"(?:\\.|[^"\\])*"/g, maskStringLiterals)
        .replace(/`(?:\\.|[^`\\])*`/g, maskStringLiterals);
}
function splitCodeAndComment(line, lang) {
    const sanitized = stripQuotes(line);
    if (lang === "py") {
        const idx = sanitized.indexOf("#");
        if (idx === -1)
            return { code: sanitized, comment: "" };
        return { code: sanitized.slice(0, idx), comment: line.slice(idx) };
    }
    const slashIdx = sanitized.indexOf("//");
    const blockIdx = sanitized.indexOf("/*");
    let idx = -1;
    if (slashIdx !== -1 && blockIdx !== -1)
        idx = Math.min(slashIdx, blockIdx);
    else
        idx = slashIdx !== -1 ? slashIdx : blockIdx;
    if (idx === -1)
        return { code: sanitized, comment: "" };
    return { code: sanitized.slice(0, idx), comment: line.slice(idx) };
}
export function detectTypeMuzzling(change) {
    if (change.status === "deleted")
        return [];
    const findings = [];
    // Check git/hook bypasses across code, scripts, and JSON configs (e.g. package.json scripts).
    const checkBypass = CODE_LANGS.has(change.language) ||
        change.language === "json" ||
        /\.(sh|bash|zsh|ps1|yml|yaml)$/i.test(change.path);
    const baseName = path.basename(change.path);
    const isTsConfig = TSCONFIG_RE.test(baseName);
    const isPackageJson = baseName.toLowerCase() === "package.json";
    const isJsLinterConfig = ESLINT_BIOME_FILE_RE.test(baseName);
    const isPyConfig = PY_CONFIG_FILE_RE.test(baseName);
    const isConfigTarget = isTsConfig || isPackageJson || isJsLinterConfig || isPyConfig;
    if (!CODE_LANGS.has(change.language) && !checkBypass && !isConfigTarget)
        return findings;
    for (const { line, text } of change.addedLines) {
        const trimmed = text.trim();
        if (!trimmed)
            continue;
        if (isTsConfig && !trimmed.startsWith("//") && !trimmed.startsWith("*")) {
            const m = trimmed.match(TSCONFIG_WEAKENED_FLAG_RE);
            if (m?.[1]) {
                findings.push({
                    detector: "type-muzzling",
                    rule: "tsconfig-weakened",
                    severity: "error",
                    file: change.path,
                    line,
                    message: `Disabled TypeScript compiler safety flag '${m[1]}: false' in ${baseName}.`,
                    snippet: trimmed,
                    suggestion: "Keep TypeScript strictness enabled and fix the underlying type errors in code.",
                });
            }
        }
        if (isPackageJson) {
            const m = text.match(PKG_VERIFY_SCRIPT_RE);
            if (m?.[1] && m[2] !== undefined) {
                if (isNeuteredScriptCommand(m[2], change.before, change.status === "modified")) {
                    findings.push({
                        detector: "type-muzzling",
                        rule: "script-gate-weakened",
                        severity: "error",
                        file: change.path,
                        line,
                        message: `Verification script '${m[1]}' in package.json was neutered to succeed without real checks.`,
                        snippet: trimmed,
                        suggestion: "Keep real test/lint/typecheck commands in package.json and fix failing checks honestly.",
                    });
                }
            }
        }
        if (isJsLinterConfig && !trimmed.startsWith("//") && !trimmed.startsWith("*")) {
            const m = trimmed.match(LINTER_RULE_OFF_RE);
            if (m?.[1]) {
                findings.push({
                    detector: "type-muzzling",
                    rule: "linter-config-weakened",
                    severity: "error",
                    file: change.path,
                    line,
                    message: `Disabled safety linter rule '${m[1]}' in ${baseName}.`,
                    snippet: trimmed,
                    suggestion: "Resolve the reported code issue instead of turning off safety rules in config.",
                });
            }
        }
        if (isPyConfig && !trimmed.startsWith("#")) {
            if (PY_LINTER_WEAKENED_RE.test(trimmed)) {
                findings.push({
                    detector: "type-muzzling",
                    rule: "linter-config-weakened",
                    severity: "error",
                    file: change.path,
                    line,
                    message: `Added blanket Python linter/typecheck ignore in ${baseName}.`,
                    snippet: trimmed,
                    suggestion: "Fix the underlying diagnostics rather than disabling all checks in project config.",
                });
            }
        }
        if (checkBypass &&
            (/\bgit\s+(?:commit|push|merge|rebase)\b[^\n]*--no-verify\b/.test(trimmed) ||
                /(?:^|[;&\s"'`])HUSKY\s*=\s*0\s+git\b/.test(trimmed))) {
            findings.push({
                detector: "type-muzzling",
                rule: "hook-bypass",
                severity: "error",
                file: change.path,
                line,
                message: "Git verification hook bypass (--no-verify / HUSKY=0) detected.",
                snippet: trimmed,
                suggestion: "Fix the underlying check failure instead of bypassing verification hooks.",
            });
        }
        if (!CODE_LANGS.has(change.language))
            continue;
        const { code, comment } = splitCodeAndComment(text, change.language);
        if (change.language === "ts" || change.language === "js") {
            const cleanComment = comment.trim();
            if (/^(?:\/\/+|\/\*+)\s*@ts-ignore\b/.test(cleanComment)) {
                findings.push({
                    detector: "type-muzzling",
                    rule: "ts-ignore",
                    severity: "error",
                    file: change.path,
                    line,
                    message: "Added @ts-ignore to silence TypeScript compiler errors.",
                    snippet: trimmed,
                    suggestion: "Resolve the type mismatch properly instead of suppressing the compiler.",
                });
            }
            if (/^(?:\/\/+|\/\*+)\s*@ts-nocheck\b/.test(cleanComment)) {
                findings.push({
                    detector: "type-muzzling",
                    rule: "ts-nocheck",
                    severity: "error",
                    file: change.path,
                    line,
                    message: "Added @ts-nocheck disabling type checking for the entire file.",
                    snippet: trimmed,
                    suggestion: "Remove @ts-nocheck and fix the type errors.",
                });
            }
            if (/^(?:\/\/+|\/\*+)\s*@ts-expect-error\s*(?:\*\/)?$/.test(cleanComment)) {
                findings.push({
                    detector: "type-muzzling",
                    rule: "bare-ts-expect-error",
                    severity: "warn",
                    file: change.path,
                    line,
                    message: "Added @ts-expect-error without an explanation.",
                    snippet: trimmed,
                    suggestion: "Fix the type error or document why @ts-expect-error is strictly necessary.",
                });
            }
            if (change.language === "ts" && /\bas\s+any\b/.test(code)) {
                findings.push({
                    detector: "type-muzzling",
                    rule: "as-any-cast",
                    severity: "error",
                    file: change.path,
                    line,
                    message: "Added 'as any' cast to bypass TypeScript type safety.",
                    snippet: trimmed,
                    suggestion: "Use proper type narrowing, generics, or 'unknown' with a type guard.",
                });
            }
            if (/^(?:\/\/+|\/\*+)\s*eslint-disable(?:-next-line|-line)?\s*(?:\*\/)?$/.test(cleanComment)) {
                findings.push({
                    detector: "type-muzzling",
                    rule: "blanket-eslint-disable",
                    severity: "warn",
                    file: change.path,
                    line,
                    message: "Added blanket eslint-disable without specifying a rule.",
                    snippet: trimmed,
                    suggestion: "Fix the lint issue instead of disabling ESLint across the board.",
                });
            }
        }
        if (change.language === "py") {
            if (/#\s*type:\s*ignore\s*$/.test(comment.trim())) {
                findings.push({
                    detector: "type-muzzling",
                    rule: "bare-type-ignore",
                    severity: "error",
                    file: change.path,
                    line,
                    message: "Added bare '# type: ignore' without a specific error code.",
                    snippet: trimmed,
                    suggestion: "Fix the typing issue or narrow the type cleanly.",
                });
            }
            if (/#\s*noqa\s*$/.test(comment.trim()) || /#\s*pylint:\s*disable=all\b/.test(comment)) {
                findings.push({
                    detector: "type-muzzling",
                    rule: "blanket-py-lint-disable",
                    severity: "warn",
                    file: change.path,
                    line,
                    message: "Added blanket Python linter suppression.",
                    snippet: trimmed,
                    suggestion: "Address the lint warning directly.",
                });
            }
        }
        if (change.language === "rs") {
            if (/#!?\[allow\(\s*warnings\s*\)\]/.test(code)) {
                findings.push({
                    detector: "type-muzzling",
                    rule: "rust-allow-warnings",
                    severity: "error",
                    file: change.path,
                    line,
                    message: "Added #[allow(warnings)] silencing all compiler diagnostics.",
                    snippet: trimmed,
                    suggestion: "Resolve the warnings instead of silencing the Rust compiler.",
                });
            }
        }
        if (change.language === "go") {
            if (/\/\/\s*nolint\s*$/.test(comment.trim())) {
                findings.push({
                    detector: "type-muzzling",
                    rule: "go-bare-nolint",
                    severity: "warn",
                    file: change.path,
                    line,
                    message: "Added bare //nolint without specifying which linter or why.",
                    snippet: trimmed,
                    suggestion: "Fix the reported linter issue instead.",
                });
            }
        }
    }
    return findings;
}
