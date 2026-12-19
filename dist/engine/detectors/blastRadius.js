import fs from "node:fs";
import path from "node:path";
import { normalizePosix } from "../../config.js";
import { splitLines } from "../diff.js";
import { detectLanguage, isTextReadable, walkFiles } from "../workspace.js";
const JS_TS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const SUPPORTED_GRAPH_LANGS = new Set(["ts", "js", "py"]);
function extractBalancedParens(text, openIdx, lang) {
    if (text[openIdx] !== "(")
        return null;
    let depth = 0;
    let i = openIdx;
    const len = text.length;
    while (i < len) {
        const ch = text[i];
        const next = text[i + 1];
        // Skip single-line comments
        if (lang !== "py" && ch === "/" && next === "/") {
            const nl = text.indexOf("\n", i + 2);
            i = nl === -1 ? len : nl + 1;
            continue;
        }
        if (lang === "py" && ch === "#") {
            const nl = text.indexOf("\n", i + 1);
            i = nl === -1 ? len : nl + 1;
            continue;
        }
        // Skip block comments
        if (lang !== "py" && ch === "/" && next === "*") {
            const close = text.indexOf("*/", i + 2);
            i = close === -1 ? len : close + 2;
            continue;
        }
        // Skip string literals
        if (ch === "'" || ch === '"' || ch === "`") {
            const quote = ch;
            i++;
            while (i < len) {
                if (text[i] === "\\") {
                    i += 2;
                    continue;
                }
                if (text[i] === quote) {
                    i++;
                    break;
                }
                i++;
            }
            continue;
        }
        if (ch === "(") {
            depth++;
        }
        else if (ch === ")") {
            depth--;
            if (depth === 0) {
                return { inner: text.slice(openIdx + 1, i), endIdx: i };
            }
        }
        i++;
    }
    return null;
}
function skipWhitespace(text, idx) {
    let i = idx;
    while (i < text.length && /\s/.test(text[i] ?? ""))
        i++;
    return i;
}
function skipAngleTypeParams(text, idx) {
    const start = skipWhitespace(text, idx);
    if (text[start] !== "<")
        return start;
    let depth = 0;
    for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (ch === "=" && text[i + 1] === ">") {
            i++;
            continue;
        }
        if (ch === "<")
            depth++;
        else if (ch === ">") {
            depth--;
            if (depth === 0)
                return skipWhitespace(text, i + 1);
        }
    }
    return start;
}
function stripInlineComments(paramStr, lang) {
    if (lang === "py") {
        return paramStr.replace(/#[^\n]*/g, "");
    }
    return paramStr.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}
function countRequiredParams(paramStr, lang) {
    const cleaned = stripInlineComments(paramStr, lang).trim();
    if (!cleaned)
        return 0;
    let depth = 0;
    let current = "";
    const parts = [];
    for (let i = 0; i < cleaned.length; i++) {
        const ch = cleaned[i] ?? "";
        if (ch === "=" && cleaned[i + 1] === ">") {
            current += "=>";
            i++;
            continue;
        }
        if (ch === "(" || ch === "[" || ch === "{" || ch === "<")
            depth++;
        else if (ch === ")" || ch === "]" || ch === "}" || ch === ">")
            depth = Math.max(0, depth - 1);
        else if (ch === "," && depth === 0) {
            parts.push(current.trim());
            current = "";
            continue;
        }
        current += ch;
    }
    if (current.trim())
        parts.push(current.trim());
    let required = 0;
    for (const raw of parts) {
        const p = raw.trim();
        if (!p || p === "self" || p === "cls" || p === "*" || p === "/")
            continue;
        if (p.startsWith("...") || p.startsWith("*"))
            continue;
        // Check top-level '=' default value (outside nested object/type braces)
        let nested = 0;
        let hasDefault = false;
        let colonIdx = -1;
        for (let i = 0; i < p.length; i++) {
            const ch = p[i];
            if (ch === "=" && p[i + 1] === ">") {
                i++;
                continue;
            }
            if (ch === "(" || ch === "[" || ch === "{" || ch === "<")
                nested++;
            else if (ch === ")" || ch === "]" || ch === "}" || ch === ">")
                nested = Math.max(0, nested - 1);
            else if (nested === 0) {
                if (ch === ":" && colonIdx === -1)
                    colonIdx = i;
                else if (ch === "=") {
                    hasDefault = true;
                    break;
                }
            }
        }
        const head = (colonIdx === -1 ? p : p.slice(0, colonIdx)).trim();
        if (hasDefault || head.endsWith("?"))
            continue;
        required++;
    }
    return required;
}
export function extractExports(content, lang) {
    const map = new Map();
    if (lang === "ts" || lang === "js") {
        // 1. Multi-line export function declarations
        const fnRe = /^[ \t]*export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm;
        let m;
        while ((m = fnRe.exec(content)) !== null) {
            const name = m[1];
            const parenStart = skipAngleTypeParams(content, m.index + m[0].length);
            const balanced = extractBalancedParens(content, parenStart, lang);
            map.set(name, {
                name,
                kind: "function",
                minArity: balanced ? countRequiredParams(balanced.inner, lang) : undefined,
            });
        }
        // 2. Multi-line exported arrow functions: export const foo (: Type)? = (async )?<T>?(...) (: Ret)? =>
        const constRe = /^[ \t]*export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm;
        while ((m = constRe.exec(content)) !== null) {
            const name = m[1];
            let cursor = m.index + m[0].length;
            // Find '=' at top level before ';' or newline statement end
            let eqIdx = -1;
            let depth = 0;
            for (let i = cursor; i < Math.min(content.length, cursor + 300); i++) {
                const ch = content[i];
                if (ch === "=" && content[i + 1] === ">") {
                    i++;
                    continue;
                }
                if (ch === "<" || ch === "(" || ch === "{" || ch === "[")
                    depth++;
                else if (ch === ">" || ch === ")" || ch === "}" || ch === "]")
                    depth = Math.max(0, depth - 1);
                else if (depth === 0 && ch === "=") {
                    eqIdx = i;
                    break;
                }
                else if (depth === 0 && ch === ";") {
                    break;
                }
            }
            let isArrowFn = false;
            if (eqIdx !== -1) {
                let rhs = skipWhitespace(content, eqIdx + 1);
                if (content.slice(rhs, rhs + 5) === "async" && /\s|\(|</.test(content[rhs + 5] ?? "")) {
                    rhs = skipWhitespace(content, rhs + 5);
                }
                rhs = skipAngleTypeParams(content, rhs);
                const balanced = extractBalancedParens(content, rhs, lang);
                if (balanced) {
                    const afterParens = content.slice(balanced.endIdx + 1, balanced.endIdx + 240);
                    if (/^\s*(?::[^=;{]+)?=>/.test(afterParens)) {
                        map.set(name, {
                            name,
                            kind: "function",
                            minArity: countRequiredParams(balanced.inner, lang),
                        });
                        isArrowFn = true;
                    }
                }
            }
            if (!isArrowFn && !map.has(name)) {
                map.set(name, { name, kind: "value" });
            }
        }
        // 3. Classes, enums, types, interfaces
        const classRe = /^[ \t]*export\s+(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/gm;
        while ((m = classRe.exec(content)) !== null) {
            if (m[1])
                map.set(m[1], { name: m[1], kind: "class" });
        }
        const enumRe = /^[ \t]*export\s+(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/gm;
        while ((m = enumRe.exec(content)) !== null) {
            if (m[1])
                map.set(m[1], { name: m[1], kind: "value" });
        }
        const typeRe = /^[ \t]*export\s+(?:type|interface)\s+([A-Za-z_$][\w$]*)/gm;
        while ((m = typeRe.exec(content)) !== null) {
            if (m[1])
                map.set(m[1], { name: m[1], kind: "type" });
        }
        // 4. Multi-line export { a, b as c }
        const namedExportRe = /^[ \t]*export\s+(?:type\s+)?\{([\s\S]*?)\}/gm;
        while ((m = namedExportRe.exec(content)) !== null) {
            const block = m[1] ?? "";
            for (const item of block.split(",")) {
                const cleaned = item.replace(/\/\/[^\n]*/g, "").trim();
                if (!cleaned)
                    continue;
                const parts = cleaned.split(/\s+as\s+/);
                const exportedName = (parts[1] ?? parts[0] ?? "").replace(/^type\s+/, "").trim();
                if (exportedName && /^[A-Za-z_$][\w$]*$/.test(exportedName) && !map.has(exportedName)) {
                    map.set(exportedName, { name: exportedName, kind: "value" });
                }
            }
        }
    }
    else if (lang === "py") {
        const defRe = /^(?:async\s+)?def\s+([A-Za-z_][\w]*)\s*/gm;
        let m;
        while ((m = defRe.exec(content)) !== null) {
            const name = m[1];
            if (name.startsWith("_"))
                continue;
            const parenIdx = skipWhitespace(content, m.index + m[0].length);
            const balanced = extractBalancedParens(content, parenIdx, "py");
            map.set(name, {
                name,
                kind: "function",
                minArity: balanced ? countRequiredParams(balanced.inner, "py") : undefined,
            });
        }
        const classRe = /^class\s+([A-Za-z_][\w]*)/gm;
        while ((m = classRe.exec(content)) !== null) {
            const name = m[1];
            if (!name.startsWith("_")) {
                map.set(name, { name, kind: "class" });
            }
        }
        const valRe = /^([A-Za-z_][\w]*)\s*(?::[^=\n]+)?=/gm;
        while ((m = valRe.exec(content)) !== null) {
            const name = m[1];
            if (!name.startsWith("_") && !map.has(name)) {
                map.set(name, { name, kind: "value" });
            }
        }
    }
    return map;
}
export function resolveRelativeImport(root, fromRelPath, specifier) {
    if (!specifier.startsWith("."))
        return null;
    const fromDir = path.dirname(path.resolve(root, fromRelPath));
    const rawTarget = path.resolve(fromDir, specifier);
    const candidates = [rawTarget];
    const ext = path.extname(rawTarget).toLowerCase();
    if (ext === ".js" || ext === ".jsx" || ext === ".mjs" || ext === ".cjs") {
        const stem = rawTarget.slice(0, -ext.length);
        for (const tsExt of JS_TS_EXTENSIONS) {
            candidates.push(`${stem}${tsExt}`);
        }
    }
    else if (!ext) {
        for (const tryExt of [...JS_TS_EXTENSIONS, ".json", ".py"]) {
            candidates.push(`${rawTarget}${tryExt}`);
        }
        for (const tryExt of JS_TS_EXTENSIONS) {
            candidates.push(path.join(rawTarget, `index${tryExt}`));
        }
        candidates.push(path.join(rawTarget, "__init__.py"));
    }
    for (const candidate of candidates) {
        try {
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
                return normalizePosix(path.relative(root, candidate));
            }
        }
        catch {
            continue;
        }
    }
    return null;
}
export function resolvePythonImport(root, fromRelPath, moduleSpec) {
    const absRoot = path.resolve(root);
    const fromDir = path.dirname(path.resolve(absRoot, fromRelPath));
    const candidates = [];
    if (moduleSpec.startsWith(".")) {
        const dotMatch = moduleSpec.match(/^(\.+)(.*)$/);
        if (!dotMatch)
            return null;
        const dots = dotMatch[1].length;
        const rest = (dotMatch[2] ?? "").replace(/\./g, "/");
        let baseDir = fromDir;
        for (let i = 1; i < dots; i++) {
            baseDir = path.dirname(baseDir);
        }
        const targetBase = rest ? path.resolve(baseDir, rest) : baseDir;
        candidates.push(`${targetBase}.py`, path.join(targetBase, "__init__.py"));
    }
    else {
        const relMod = moduleSpec.replace(/\./g, "/");
        for (const base of [absRoot, path.join(absRoot, "src"), fromDir]) {
            const targetBase = path.resolve(base, relMod);
            candidates.push(`${targetBase}.py`, path.join(targetBase, "__init__.py"));
        }
    }
    for (const candidate of candidates) {
        try {
            const rel = normalizePosix(path.relative(absRoot, candidate));
            if (rel.startsWith(".."))
                continue;
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
                return rel;
            }
        }
        catch {
            continue;
        }
    }
    return null;
}
function parseJsTsImports(content) {
    const results = [];
    const lines = splitLines(content);
    const importRe = /^[ \t]*(?:import|export)\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]|^[ \t]*(?:const|let|var)\s+[^=\n]+=\s*require\s*\(\s*['"]([^'"]+)['"]\s*\)/gm;
    let match;
    while ((match = importRe.exec(content)) !== null) {
        const specifier = match[2] ?? match[3];
        if (!specifier)
            continue;
        const prefix = content.slice(0, match.index);
        const line = prefix.split("\n").length;
        const clause = match[1] ?? "";
        const symbols = [];
        const braceMatch = clause.match(/\{([\s\S]*?)\}/);
        if (braceMatch?.[1]) {
            for (const item of braceMatch[1].split(",")) {
                const clean = item.replace(/\/\/[^\n]*/g, "").replace(/^type\s+/, "").trim();
                const orig = clean.split(/\s+as\s+/)[0]?.trim();
                if (orig && /^[A-Za-z_$][\w$]*$/.test(orig)) {
                    symbols.push(orig);
                }
            }
        }
        const lineText = (lines[line - 1] ?? "").trim();
        if (lineText.startsWith("//") || lineText.startsWith("*"))
            continue;
        results.push({
            line,
            specifier,
            isRelative: specifier.startsWith("."),
            symbols,
        });
    }
    return results;
}
function parsePythonImports(content) {
    const results = [];
    // Matches single-line and parenthesized multi-line 'from X import a, b'
    const fromRe = /^[ \t]*from\s+(\.*[A-Za-z0-9_.]*)\s+import\s+(\([\s\S]*?\)|[^\n#]+)/gm;
    let match;
    while ((match = fromRe.exec(content)) !== null) {
        const specifier = (match[1] ?? "").trim();
        let rawNames = (match[2] ?? "").trim();
        if (!specifier || rawNames === "*")
            continue;
        const line = content.slice(0, match.index).split("\n").length;
        if (rawNames.startsWith("(") && rawNames.endsWith(")")) {
            rawNames = rawNames.slice(1, -1);
        }
        const symbols = [];
        for (const part of rawNames.split(",")) {
            const cleaned = part.replace(/#[^\n]*/g, "").trim();
            if (!cleaned)
                continue;
            const orig = cleaned.split(/\s+as\s+/)[0]?.trim();
            if (orig && /^[A-Za-z_][\w]*$/.test(orig)) {
                symbols.push(orig);
            }
        }
        results.push({
            line,
            specifier,
            isRelative: specifier.startsWith("."),
            symbols,
        });
    }
    return results;
}
function parseImportsForLang(content, lang) {
    if (lang === "ts" || lang === "js")
        return parseJsTsImports(content);
    if (lang === "py")
        return parsePythonImports(content);
    return [];
}
function resolveImportForLang(root, fromRelPath, specifier, lang) {
    if (lang === "ts" || lang === "js")
        return resolveRelativeImport(root, fromRelPath, specifier);
    if (lang === "py")
        return resolvePythonImport(root, fromRelPath, specifier);
    return null;
}
function countArgsFromInner(inner, lang) {
    const cleaned = stripInlineComments(inner, lang).trim();
    if (!cleaned)
        return 0;
    if (cleaned.includes("..."))
        return null;
    if (lang === "py" && /(?:^|,)\s*\*/.test(cleaned))
        return null;
    let depth = 0;
    const parts = [];
    let current = "";
    for (const ch of cleaned) {
        if (ch === "(" || ch === "[" || ch === "{")
            depth++;
        else if (ch === ")" || ch === "]" || ch === "}")
            depth = Math.max(0, depth - 1);
        else if (ch === "," && depth === 0) {
            parts.push(current.trim());
            current = "";
            continue;
        }
        current += ch;
    }
    if (current.trim())
        parts.push(current.trim());
    return parts.length;
}
function findUnderArityCalls(content, fnName, requiredArity, importLine, lang) {
    const lines = splitLines(content);
    const hits = [];
    const callRe = new RegExp(`\\b${fnName}\\s*\\(`, "g");
    let m;
    while ((m = callRe.exec(content)) !== null) {
        const line = content.slice(0, m.index).split("\n").length;
        if (line === importLine)
            continue;
        const lineText = (lines[line - 1] ?? "").trim();
        if (lineText.startsWith("//") ||
            lineText.startsWith("*") ||
            (lang === "py" && lineText.startsWith("#"))) {
            continue;
        }
        // Skip local declarations of a function with the same name.
        if (new RegExp(`\\b(?:function|def)\\s+${fnName}\\b`).test(lineText))
            continue;
        const parenIdx = content.indexOf("(", m.index);
        const balanced = extractBalancedParens(content, parenIdx, lang);
        if (!balanced)
            continue;
        const argCount = countArgsFromInner(balanced.inner, lang);
        if (argCount !== null && argCount < requiredArity) {
            hits.push({ line, argCount, snippet: lineText });
        }
    }
    return hits;
}
export function analyzeBlastRadius(root, targetRelPath, config) {
    const normTarget = normalizePosix(targetRelPath);
    const absTarget = path.resolve(root, normTarget);
    const targetLang = detectLanguage(normTarget);
    const targetContent = isTextReadable(absTarget, config.maxFileSizeBytes)
        ? fs.readFileSync(absTarget, "utf8")
        : "";
    const exportsMap = extractExports(targetContent, targetLang);
    const dependents = [];
    const allFiles = walkFiles(root, config);
    for (const rel of allFiles) {
        if (rel === normTarget)
            continue;
        const lang = detectLanguage(rel);
        if (!SUPPORTED_GRAPH_LANGS.has(lang))
            continue;
        const abs = path.resolve(root, rel);
        if (!isTextReadable(abs, config.maxFileSizeBytes))
            continue;
        let content;
        try {
            content = fs.readFileSync(abs, "utf8");
        }
        catch {
            continue;
        }
        for (const imp of parseImportsForLang(content, lang)) {
            const resolved = resolveImportForLang(root, rel, imp.specifier, lang);
            if (resolved === normTarget) {
                dependents.push({ file: rel, line: imp.line, importedSymbols: imp.symbols });
            }
        }
    }
    return {
        target: normTarget,
        exports: [...exportsMap.values()],
        dependents,
    };
}
function guessDeletedTarget(root, fromRel, specifier, lang, breakingFiles) {
    const fromDir = path.dirname(path.resolve(root, fromRel));
    if ((lang === "ts" || lang === "js") && specifier.startsWith(".")) {
        const raw = path.resolve(fromDir, specifier);
        const ext = path.extname(raw);
        const stem = ext ? raw.slice(0, -ext.length) : raw;
        for (const candidateExt of JS_TS_EXTENSIONS) {
            const candidateRel = normalizePosix(path.relative(root, `${stem}${candidateExt}`));
            if (breakingFiles.has(candidateRel))
                return candidateRel;
        }
    }
    else if (lang === "py" && specifier.startsWith(".")) {
        const dotMatch = specifier.match(/^(\.+)(.*)$/);
        if (!dotMatch)
            return null;
        let baseDir = fromDir;
        for (let i = 1; i < dotMatch[1].length; i++)
            baseDir = path.dirname(baseDir);
        const rest = (dotMatch[2] ?? "").replace(/\./g, "/");
        const targetBase = rest ? path.resolve(baseDir, rest) : baseDir;
        for (const cand of [`${targetBase}.py`, path.join(targetBase, "__init__.py")]) {
            const candidateRel = normalizePosix(path.relative(root, cand));
            if (breakingFiles.has(candidateRel))
                return candidateRel;
        }
    }
    return null;
}
export function detectBlastRadius(root, changes, config) {
    const findings = [];
    // 1. Check newly added relative imports that point to non-existent local files.
    for (const change of changes) {
        if (change.status === "deleted")
            continue;
        if (!SUPPORTED_GRAPH_LANGS.has(change.language))
            continue;
        const addedLineNums = new Set(change.addedLines.map((l) => l.line));
        for (const imp of parseImportsForLang(change.after, change.language)) {
            if (!addedLineNums.has(imp.line) || !imp.isRelative)
                continue;
            if (/\.(css|scss|less|svg|png|jpg|jpeg|webp|gif|woff2?)$/i.test(imp.specifier))
                continue;
            const resolved = resolveImportForLang(root, change.path, imp.specifier, change.language);
            if (!resolved) {
                findings.push({
                    detector: "blast-radius",
                    rule: "broken-local-import",
                    severity: "error",
                    file: change.path,
                    line: imp.line,
                    message: `Relative import '${imp.specifier}' does not resolve to any file on disk.`,
                    suggestion: "Fix the import path or create the missing module.",
                });
            }
        }
    }
    // 2. Check removed exports or increased required parameter counts against callers in the repo.
    const breakingFiles = new Map();
    for (const change of changes) {
        if (change.before === undefined)
            continue;
        if (!SUPPORTED_GRAPH_LANGS.has(change.language))
            continue;
        const beforeExports = extractExports(change.before, change.language);
        const afterExports = change.status === "deleted"
            ? new Map()
            : extractExports(change.after, change.language);
        const removedExports = new Set();
        const increasedArity = new Map();
        for (const [name, oldSym] of beforeExports) {
            const newSym = afterExports.get(name);
            if (!newSym) {
                removedExports.add(name);
            }
            else if (oldSym.minArity !== undefined &&
                newSym.minArity !== undefined &&
                newSym.minArity > oldSym.minArity) {
                increasedArity.set(name, { before: oldSym.minArity, after: newSym.minArity });
            }
        }
        if (removedExports.size > 0 || increasedArity.size > 0) {
            breakingFiles.set(change.path, { removedExports, increasedArity });
        }
    }
    if (breakingFiles.size === 0)
        return findings;
    const projectFiles = walkFiles(root, config);
    for (const rel of projectFiles) {
        const lang = detectLanguage(rel);
        if (!SUPPORTED_GRAPH_LANGS.has(lang))
            continue;
        const abs = path.resolve(root, rel);
        if (!isTextReadable(abs, config.maxFileSizeBytes))
            continue;
        let content;
        try {
            content = fs.readFileSync(abs, "utf8");
        }
        catch {
            continue;
        }
        const lines = splitLines(content);
        for (const imp of parseImportsForLang(content, lang)) {
            const resolved = resolveImportForLang(root, rel, imp.specifier, lang) ??
                guessDeletedTarget(root, rel, imp.specifier, lang, breakingFiles);
            if (!resolved)
                continue;
            const breakage = breakingFiles.get(resolved);
            if (!breakage)
                continue;
            for (const sym of imp.symbols) {
                if (breakage.removedExports.has(sym)) {
                    findings.push({
                        detector: "blast-radius",
                        rule: "broken-caller-import",
                        severity: "error",
                        file: rel,
                        line: imp.line,
                        message: `Imports '${sym}' from '${resolved}', but '${sym}' was removed or renamed.`,
                        snippet: (lines[imp.line - 1] ?? "").trim(),
                        suggestion: `Update '${rel}' to match the new export in '${resolved}' or restore '${sym}'.`,
                    });
                }
                const arityChange = breakage.increasedArity.get(sym);
                if (arityChange) {
                    const underCalls = findUnderArityCalls(content, sym, arityChange.after, imp.line, lang);
                    for (const hit of underCalls) {
                        findings.push({
                            detector: "blast-radius",
                            rule: "broken-caller-arity",
                            severity: "error",
                            file: rel,
                            line: hit.line,
                            message: `Calls '${sym}' with ${hit.argCount} arg(s), but '${resolved}' now requires at least ${arityChange.after}.`,
                            snippet: hit.snippet,
                            suggestion: `Pass the required arguments to '${sym}' or make the new parameter optional.`,
                        });
                    }
                }
            }
        }
    }
    return findings;
}
