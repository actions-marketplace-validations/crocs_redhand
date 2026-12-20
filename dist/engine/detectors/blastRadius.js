import fs from "node:fs";
import path from "node:path";
import { isIgnoredPath, normalizePosix } from "../../config.js";
import { splitLines } from "../diff.js";
import { detectLanguage, isTextReadable, walkFiles } from "../workspace.js";
const JS_TS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const SUPPORTED_GRAPH_LANGS = new Set(["ts", "js", "py"]);
export function parseJsoncSafe(raw) {
    let stripped = "";
    let i = 0;
    const len = raw.length;
    let inString = false;
    while (i < len) {
        const ch = raw[i];
        const next = raw[i + 1];
        if (inString) {
            stripped += ch;
            if (ch === "\\" && i + 1 < len) {
                stripped += raw[i + 1];
                i += 2;
                continue;
            }
            if (ch === '"') {
                inString = false;
            }
            i++;
            continue;
        }
        if (ch === '"') {
            inString = true;
            stripped += ch;
            i++;
            continue;
        }
        if (ch === "/" && next === "/") {
            const nl = raw.indexOf("\n", i + 2);
            if (nl === -1)
                break;
            i = nl;
            continue;
        }
        if (ch === "/" && next === "*") {
            const close = raw.indexOf("*/", i + 2);
            if (close === -1)
                break;
            i = close + 2;
            continue;
        }
        stripped += ch;
        i++;
    }
    // Remove trailing commas outside string literals.
    let cleaned = "";
    inString = false;
    for (let j = 0; j < stripped.length; j++) {
        const ch = stripped[j];
        if (inString) {
            cleaned += ch;
            if (ch === "\\" && j + 1 < stripped.length) {
                cleaned += stripped[j + 1];
                j++;
                continue;
            }
            if (ch === '"')
                inString = false;
            continue;
        }
        if (ch === '"') {
            inString = true;
            cleaned += ch;
            continue;
        }
        if (ch === ",") {
            let k = j + 1;
            while (k < stripped.length && /\s/.test(stripped[k]))
                k++;
            if (stripped[k] === "}" || stripped[k] === "]") {
                continue;
            }
        }
        cleaned += ch;
    }
    try {
        const parsed = JSON.parse(cleaned);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? parsed
            : null;
    }
    catch {
        return null;
    }
}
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
function resolveJsTsCandidateTarget(absRoot, rawTargetAbs, fileSet) {
    const candidates = [rawTargetAbs];
    const ext = path.extname(rawTargetAbs).toLowerCase();
    if (ext === ".js" || ext === ".jsx" || ext === ".mjs" || ext === ".cjs") {
        const stem = rawTargetAbs.slice(0, -ext.length);
        for (const tsExt of JS_TS_EXTENSIONS) {
            candidates.push(`${stem}${tsExt}`);
        }
    }
    else if (ext === ".ts" && rawTargetAbs.toLowerCase().endsWith(".d.ts")) {
        const stem = rawTargetAbs.slice(0, -5);
        for (const tsExt of JS_TS_EXTENSIONS) {
            candidates.push(`${stem}${tsExt}`);
        }
    }
    else if (!ext) {
        for (const tryExt of [...JS_TS_EXTENSIONS, ".json", ".py"]) {
            candidates.push(`${rawTargetAbs}${tryExt}`);
        }
        for (const tryExt of JS_TS_EXTENSIONS) {
            candidates.push(path.join(rawTargetAbs, `index${tryExt}`));
        }
        candidates.push(path.join(rawTargetAbs, "__init__.py"));
    }
    for (const candidate of candidates) {
        const rel = normalizePosix(path.relative(absRoot, candidate));
        if (!rel || rel.startsWith("..") || path.isAbsolute(rel))
            continue;
        if (fileSet) {
            if (fileSet.has(rel))
                return rel;
            continue;
        }
        try {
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
function extractExportTargetStrings(val) {
    if (typeof val === "string")
        return [val];
    if (Array.isArray(val)) {
        const out = [];
        for (const item of val)
            out.push(...extractExportTargetStrings(item));
        return out;
    }
    if (val && typeof val === "object") {
        const obj = val;
        const orderedKeys = ["source", "types", "import", "module", "default", "require", "node"];
        const out = [];
        for (const k of orderedKeys) {
            if (k in obj)
                out.push(...extractExportTargetStrings(obj[k]));
        }
        for (const [k, v] of Object.entries(obj)) {
            if (!orderedKeys.includes(k))
                out.push(...extractExportTargetStrings(v));
        }
        return out;
    }
    return [];
}
function mapDistHintToSrcHints(hint) {
    const clean = hint.replace(/^\.\//, "");
    const variants = [clean];
    const distMatch = clean.match(/^(?:dist|build|lib|esm|cjs)\/(.+)$/);
    if (distMatch?.[1]) {
        const inner = distMatch[1].replace(/\.(?:d\.ts|[cm]?js)$/, "");
        variants.unshift(`src/${inner}`, inner);
    }
    return variants;
}
function loadMergedCompilerOptions(absConfigPath, maxBytes, depth = 0) {
    if (depth > 4 || !isTextReadable(absConfigPath, maxBytes))
        return null;
    let raw;
    try {
        raw = fs.readFileSync(absConfigPath, "utf8");
    }
    catch {
        return null;
    }
    const parsed = parseJsoncSafe(raw);
    if (!parsed)
        return null;
    const configDir = path.dirname(absConfigPath);
    let parentOpts = null;
    if (typeof parsed.extends === "string" && parsed.extends.startsWith(".")) {
        let extTarget = path.resolve(configDir, parsed.extends);
        if (!fs.existsSync(extTarget) && !extTarget.endsWith(".json")) {
            extTarget = `${extTarget}.json`;
        }
        parentOpts = loadMergedCompilerOptions(extTarget, maxBytes, depth + 1);
    }
    const co = parsed.compilerOptions && typeof parsed.compilerOptions === "object"
        ? parsed.compilerOptions
        : {};
    const ownBaseUrl = typeof co.baseUrl === "string" ? co.baseUrl : undefined;
    const baseUrl = ownBaseUrl ?? parentOpts?.baseUrl;
    const baseUrlDir = ownBaseUrl !== undefined ? configDir : (parentOpts?.baseUrlDir ?? configDir);
    let paths = parentOpts?.paths
        ? { ...parentOpts.paths }
        : undefined;
    if (co.paths && typeof co.paths === "object" && !Array.isArray(co.paths)) {
        paths = paths ?? {};
        for (const [pattern, arr] of Object.entries(co.paths)) {
            if (Array.isArray(arr)) {
                const strs = arr.filter((x) => typeof x === "string");
                if (strs.length > 0)
                    paths[pattern] = strs;
            }
        }
    }
    return { baseUrl, paths, baseUrlDir };
}
export function buildWorkspaceResolver(root, allFiles, config) {
    const absRoot = path.resolve(root);
    const fileSet = new Set(allFiles);
    const packages = new Map();
    const tsScopes = [];
    const pythonRootSet = new Set([absRoot, path.join(absRoot, "src")]);
    for (const rel of allFiles) {
        const base = path.basename(rel);
        const lowerBase = base.toLowerCase();
        if (lowerBase === "__init__.py") {
            const pkgParent = path.dirname(path.dirname(path.resolve(absRoot, rel)));
            if (!normalizePosix(path.relative(absRoot, pkgParent)).startsWith("..")) {
                pythonRootSet.add(pkgParent);
            }
        }
        if (lowerBase === "package.json") {
            const absPkg = path.resolve(absRoot, rel);
            if (!isTextReadable(absPkg, config.maxFileSizeBytes))
                continue;
            let parsed = null;
            try {
                parsed = parseJsoncSafe(fs.readFileSync(absPkg, "utf8"));
            }
            catch {
                parsed = null;
            }
            if (!parsed || typeof parsed.name !== "string" || !parsed.name.trim())
                continue;
            const pkgName = parsed.name.trim();
            const dirRel = normalizePosix(path.dirname(rel));
            const cleanDirRel = dirRel === "." ? "" : dirRel;
            const entryHints = [];
            for (const field of ["source", "module", "types", "typings", "main"]) {
                if (typeof parsed[field] === "string" && parsed[field].trim()) {
                    entryHints.push(...mapDistHintToSrcHints(parsed[field].trim()));
                }
            }
            entryHints.push("src/index", "index");
            packages.set(pkgName, {
                name: pkgName,
                dirRel: cleanDirRel,
                exportsField: parsed.exports,
                entryHints,
            });
            continue;
        }
        if (/^(?:tsconfig|tsconfig\.base|jsconfig)\.json$/i.test(base)) {
            const absCfg = path.resolve(absRoot, rel);
            const merged = loadMergedCompilerOptions(absCfg, config.maxFileSizeBytes);
            if (!merged)
                continue;
            const dirRel = normalizePosix(path.dirname(rel));
            const cleanDirRel = dirRel === "." ? "" : dirRel;
            const hasExplicitBaseUrl = typeof merged.baseUrl === "string";
            const baseUrlAbs = hasExplicitBaseUrl
                ? path.resolve(merged.baseUrlDir, merged.baseUrl)
                : path.dirname(absCfg);
            const mappings = [];
            if (merged.paths) {
                for (const [pattern, rawTargets] of Object.entries(merged.paths)) {
                    const starIdx = pattern.indexOf("*");
                    const hasWildcard = starIdx !== -1;
                    const prefix = hasWildcard ? pattern.slice(0, starIdx) : pattern;
                    const suffix = hasWildcard ? pattern.slice(starIdx + 1) : "";
                    const absTargets = rawTargets.map((t) => path.resolve(baseUrlAbs, t));
                    mappings.push({ prefix, suffix, hasWildcard, targets: absTargets });
                }
            }
            if (mappings.length > 0 || hasExplicitBaseUrl) {
                tsScopes.push({
                    dirRel: cleanDirRel,
                    baseUrlAbs,
                    hasExplicitBaseUrl,
                    mappings,
                });
            }
        }
    }
    // Sort deepest directory scopes first so package-local tsconfig wins over root tsconfig.
    tsScopes.sort((a, b) => b.dirRel.length - a.dirRel.length);
    return {
        root: absRoot,
        fileSet,
        packages,
        tsScopes,
        pythonRoots: [...pythonRootSet],
    };
}
function resolveWorkspacePackageImport(resolver, specifier) {
    let matchedPkg;
    let subpath = "";
    // Exact match or longest matching workspace package prefix (handles @scope/pkg and @scope/pkg/sub).
    for (const [pkgName, info] of resolver.packages) {
        if (specifier === pkgName) {
            matchedPkg = info;
            subpath = "";
            break;
        }
        if (specifier.startsWith(`${pkgName}/`)) {
            if (!matchedPkg || pkgName.length > matchedPkg.name.length) {
                matchedPkg = info;
                subpath = specifier.slice(pkgName.length + 1);
            }
        }
    }
    if (!matchedPkg) {
        return { resolved: null, matchedWorkspacePkg: false };
    }
    const pkgAbsDir = matchedPkg.dirRel
        ? path.resolve(resolver.root, matchedPkg.dirRel)
        : resolver.root;
    const candidateHints = [];
    if (!subpath) {
        if (matchedPkg.exportsField) {
            if (typeof matchedPkg.exportsField === "string") {
                candidateHints.push(...mapDistHintToSrcHints(matchedPkg.exportsField));
            }
            else if (typeof matchedPkg.exportsField === "object" && !Array.isArray(matchedPkg.exportsField)) {
                const expObj = matchedPkg.exportsField;
                if ("." in expObj) {
                    for (const t of extractExportTargetStrings(expObj["."])) {
                        candidateHints.push(...mapDistHintToSrcHints(t));
                    }
                }
                else {
                    for (const t of extractExportTargetStrings(expObj)) {
                        candidateHints.push(...mapDistHintToSrcHints(t));
                    }
                }
            }
        }
        candidateHints.push(...matchedPkg.entryHints);
    }
    else {
        if (matchedPkg.exportsField &&
            typeof matchedPkg.exportsField === "object" &&
            !Array.isArray(matchedPkg.exportsField)) {
            const expObj = matchedPkg.exportsField;
            const exactKey = `./${subpath}`;
            if (exactKey in expObj) {
                for (const t of extractExportTargetStrings(expObj[exactKey])) {
                    candidateHints.push(...mapDistHintToSrcHints(t));
                }
            }
            for (const [k, v] of Object.entries(expObj)) {
                const star = k.indexOf("*");
                if (star === -1 || !k.startsWith("./"))
                    continue;
                const pre = k.slice(2, star);
                const suf = k.slice(star + 1);
                if (subpath.startsWith(pre) && subpath.endsWith(suf)) {
                    const captured = subpath.slice(pre.length, subpath.length - suf.length);
                    for (const t of extractExportTargetStrings(v)) {
                        candidateHints.push(...mapDistHintToSrcHints(t.replace("*", captured)));
                    }
                }
            }
        }
        candidateHints.push(`src/${subpath}`, subpath);
    }
    for (const hint of candidateHints) {
        const found = resolveJsTsCandidateTarget(resolver.root, path.resolve(pkgAbsDir, hint), resolver.fileSet);
        if (found)
            return { resolved: found, matchedWorkspacePkg: true };
    }
    return { resolved: null, matchedWorkspacePkg: true };
}
function resolveTsConfigAliasImport(resolver, fromRelPath, specifier) {
    const normFrom = normalizePosix(fromRelPath);
    let matchedAlias = false;
    for (const scope of resolver.tsScopes) {
        const inScope = scope.dirRel === "" || normFrom === scope.dirRel || normFrom.startsWith(`${scope.dirRel}/`);
        if (!inScope)
            continue;
        for (const mapping of scope.mappings) {
            if (mapping.hasWildcard) {
                if (!specifier.startsWith(mapping.prefix) ||
                    !specifier.endsWith(mapping.suffix) ||
                    specifier.length < mapping.prefix.length + mapping.suffix.length) {
                    continue;
                }
                matchedAlias = true;
                const wildcardVal = specifier.slice(mapping.prefix.length, specifier.length - mapping.suffix.length);
                for (const targetPattern of mapping.targets) {
                    const expanded = targetPattern.replace("*", wildcardVal);
                    const found = resolveJsTsCandidateTarget(resolver.root, expanded, resolver.fileSet);
                    if (found)
                        return { resolved: found, matchedAlias: true };
                }
            }
            else if (specifier === mapping.prefix) {
                matchedAlias = true;
                for (const targetExact of mapping.targets) {
                    const found = resolveJsTsCandidateTarget(resolver.root, targetExact, resolver.fileSet);
                    if (found)
                        return { resolved: found, matchedAlias: true };
                }
            }
        }
        if (scope.hasExplicitBaseUrl && !specifier.startsWith("@") && !specifier.includes(":")) {
            const found = resolveJsTsCandidateTarget(resolver.root, path.resolve(scope.baseUrlAbs, specifier), resolver.fileSet);
            if (found)
                return { resolved: found, matchedAlias: true };
        }
    }
    return { resolved: null, matchedAlias };
}
export function resolveRelativeImport(root, fromRelPath, specifier, fileSet) {
    if (!specifier.startsWith("."))
        return null;
    const absRoot = path.resolve(root);
    const fromDir = path.dirname(path.resolve(absRoot, fromRelPath));
    const rawTarget = path.resolve(fromDir, specifier);
    return resolveJsTsCandidateTarget(absRoot, rawTarget, fileSet);
}
export function resolveJsTsImport(root, fromRelPath, specifier, resolver) {
    if (specifier.startsWith(".")) {
        return {
            resolved: resolveRelativeImport(root, fromRelPath, specifier, resolver?.fileSet),
            isLocalExpectation: true,
        };
    }
    if (!resolver ||
        specifier.startsWith("node:") ||
        specifier.startsWith("bun:") ||
        specifier.startsWith("cloudflare:") ||
        specifier.startsWith("virtual:") ||
        specifier.startsWith("http://") ||
        specifier.startsWith("https://")) {
        return { resolved: null, isLocalExpectation: false };
    }
    const wsHit = resolveWorkspacePackageImport(resolver, specifier);
    if (wsHit.resolved) {
        return { resolved: wsHit.resolved, isLocalExpectation: true };
    }
    const aliasHit = resolveTsConfigAliasImport(resolver, fromRelPath, specifier);
    if (aliasHit.resolved) {
        return { resolved: aliasHit.resolved, isLocalExpectation: true };
    }
    return {
        resolved: null,
        isLocalExpectation: wsHit.matchedWorkspacePkg || aliasHit.matchedAlias,
    };
}
export function resolvePythonImport(root, fromRelPath, moduleSpec, resolver) {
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
        const searchBases = resolver
            ? [...resolver.pythonRoots, fromDir]
            : [absRoot, path.join(absRoot, "src"), fromDir];
        for (const base of searchBases) {
            const targetBase = path.resolve(base, relMod);
            candidates.push(`${targetBase}.py`, path.join(targetBase, "__init__.py"));
        }
    }
    for (const candidate of candidates) {
        const rel = normalizePosix(path.relative(absRoot, candidate));
        if (!rel || rel.startsWith(".."))
            continue;
        if (resolver) {
            if (resolver.fileSet.has(rel))
                return rel;
            continue;
        }
        try {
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
    const importRe = /^[ \t]*import\s+(?:type\s+)?((?:\{[^;{}]*\}|\*\s+as\s+[A-Za-z_$][\w$]*|[A-Za-z_$][\w$]*(?:\s*,\s*(?:\{[^;{}]*\}|\*\s+as\s+[A-Za-z_$][\w$]*))?))\s+from\s+['"]([^'"]+)['"]|^[ \t]*export\s+(?:type\s+)?(\*(?:\s+as\s+[A-Za-z_$][\w$]*)?|\{[^;{}]*\})\s+from\s+['"]([^'"]+)['"]|^[ \t]*(?:const|let|var)\s+[^=\n;]+=\s*require\s*\(\s*['"]([^'"]+)['"]\s*\)/gm;
    let match;
    while ((match = importRe.exec(content)) !== null) {
        const specifier = match[2] ?? match[4] ?? match[5];
        if (!specifier)
            continue;
        const prefix = content.slice(0, match.index);
        const line = prefix.split("\n").length;
        const clause = match[1] ?? match[3] ?? "";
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
function parseJsTsReExports(content) {
    const edges = [];
    const starRe = /^[ \t]*export\s+\*\s+from\s+['"]([^'"]+)['"]/gm;
    let m;
    while ((m = starRe.exec(content)) !== null) {
        if (m[1]) {
            edges.push({ specifier: m[1], exportAll: true, mappings: [] });
        }
    }
    const namedRe = /^[ \t]*export\s+(?:type\s+)?\{([\s\S]*?)\}\s*from\s+['"]([^'"]+)['"]/gm;
    while ((m = namedRe.exec(content)) !== null) {
        const block = m[1] ?? "";
        const spec = m[2];
        if (!spec)
            continue;
        const mappings = [];
        for (const item of block.split(",")) {
            const clean = item.replace(/\/\/[^\n]*/g, "").replace(/^type\s+/, "").trim();
            if (!clean)
                continue;
            const parts = clean.split(/\s+as\s+/);
            const imported = parts[0]?.trim();
            const exported = (parts[1] ?? parts[0])?.trim();
            if (imported &&
                exported &&
                /^[A-Za-z_$][\w$]*$/.test(imported) &&
                /^[A-Za-z_$][\w$]*$/.test(exported)) {
                mappings.push({ imported, exported });
            }
        }
        if (mappings.length > 0) {
            edges.push({ specifier: spec, exportAll: false, mappings });
        }
    }
    return edges;
}
function parseImportsForLang(content, lang) {
    if (lang === "ts" || lang === "js")
        return parseJsTsImports(content);
    if (lang === "py")
        return parsePythonImports(content);
    return [];
}
function resolveImportForLang(root, fromRelPath, specifier, lang, resolver) {
    if (lang === "ts" || lang === "js") {
        return resolveJsTsImport(root, fromRelPath, specifier, resolver);
    }
    if (lang === "py") {
        return {
            resolved: resolvePythonImport(root, fromRelPath, specifier, resolver),
            isLocalExpectation: specifier.startsWith("."),
        };
    }
    return { resolved: null, isLocalExpectation: false };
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
function collectExpandedExports(absRoot, relFile, fileContents, resolver, config, visited = new Set()) {
    if (visited.has(relFile))
        return new Map();
    visited.add(relFile);
    const lang = detectLanguage(relFile);
    let content = fileContents.get(relFile);
    if (content === undefined) {
        const abs = path.resolve(absRoot, relFile);
        if (!isTextReadable(abs, config.maxFileSizeBytes))
            return new Map();
        try {
            content = fs.readFileSync(abs, "utf8");
            fileContents.set(relFile, content);
        }
        catch {
            return new Map();
        }
    }
    const own = extractExports(content, lang);
    if (lang === "ts" || lang === "js") {
        for (const edge of parseJsTsReExports(content)) {
            const { resolved } = resolveJsTsImport(absRoot, relFile, edge.specifier, resolver);
            if (!resolved)
                continue;
            const childExports = collectExpandedExports(absRoot, resolved, fileContents, resolver, config, visited);
            if (edge.exportAll) {
                for (const [k, sym] of childExports) {
                    if (!own.has(k))
                        own.set(k, sym);
                }
            }
            else {
                for (const { imported, exported } of edge.mappings) {
                    const childSym = childExports.get(imported);
                    if (childSym) {
                        own.set(exported, { ...childSym, name: exported });
                    }
                }
            }
        }
    }
    return own;
}
export function analyzeBlastRadius(root, targetRelPath, config) {
    const normTarget = normalizePosix(targetRelPath);
    const allFiles = walkFiles(root, config);
    const resolver = buildWorkspaceResolver(root, allFiles, config);
    const fileContents = new Map();
    const exportsMap = collectExpandedExports(root, normTarget, fileContents, resolver, config);
    // Build reverse barrel re-export graph so callers importing a barrel/package entry are included.
    const reverseBarrels = new Map();
    for (const rel of allFiles) {
        const lang = detectLanguage(rel);
        if (lang !== "ts" && lang !== "js")
            continue;
        let content = fileContents.get(rel);
        if (content === undefined) {
            const abs = path.resolve(root, rel);
            if (!isTextReadable(abs, config.maxFileSizeBytes))
                continue;
            try {
                content = fs.readFileSync(abs, "utf8");
                fileContents.set(rel, content);
            }
            catch {
                continue;
            }
        }
        for (const edge of parseJsTsReExports(content)) {
            const { resolved } = resolveJsTsImport(root, rel, edge.specifier, resolver);
            if (!resolved)
                continue;
            let parents = reverseBarrels.get(resolved);
            if (!parents) {
                parents = new Set();
                reverseBarrels.set(resolved, parents);
            }
            parents.add(rel);
        }
    }
    const reachableTargets = new Set([normTarget]);
    const queue = [normTarget];
    while (queue.length > 0) {
        const cur = queue.shift();
        const parents = reverseBarrels.get(cur);
        if (!parents)
            continue;
        for (const p of parents) {
            if (!reachableTargets.has(p)) {
                reachableTargets.add(p);
                queue.push(p);
            }
        }
    }
    const dependents = [];
    const seenDepKeys = new Set();
    for (const rel of allFiles) {
        if (rel === normTarget)
            continue;
        const lang = detectLanguage(rel);
        if (!SUPPORTED_GRAPH_LANGS.has(lang))
            continue;
        let content = fileContents.get(rel);
        if (content === undefined) {
            const abs = path.resolve(root, rel);
            if (!isTextReadable(abs, config.maxFileSizeBytes))
                continue;
            try {
                content = fs.readFileSync(abs, "utf8");
                fileContents.set(rel, content);
            }
            catch {
                continue;
            }
        }
        for (const imp of parseImportsForLang(content, lang)) {
            const { resolved } = resolveImportForLang(root, rel, imp.specifier, lang, resolver);
            if (resolved && reachableTargets.has(resolved)) {
                const key = `${rel}:${imp.line}`;
                if (!seenDepKeys.has(key)) {
                    seenDepKeys.add(key);
                    dependents.push({ file: rel, line: imp.line, importedSymbols: imp.symbols });
                }
            }
        }
    }
    return {
        target: normTarget,
        exports: [...exportsMap.values()],
        dependents,
    };
}
function guessDeletedTarget(root, fromRel, specifier, lang, breakingFiles, resolver) {
    const deletedFileSet = new Set(breakingFiles.keys());
    const shadowResolver = {
        ...resolver,
        fileSet: new Set([...resolver.fileSet, ...deletedFileSet]),
    };
    const { resolved } = resolveImportForLang(root, fromRel, specifier, lang, shadowResolver);
    if (resolved && breakingFiles.has(resolved)) {
        return resolved;
    }
    return null;
}
export function detectBlastRadius(root, changes, config) {
    const findings = [];
    const hasRelevantChanges = changes.some((c) => SUPPORTED_GRAPH_LANGS.has(c.language));
    if (!hasRelevantChanges)
        return findings;
    // A change to an assertion or function body alone needs no repository walk.
    let inventory;
    function workspace() {
        if (!inventory) {
            const files = walkFiles(root, config);
            inventory = { files, resolver: buildWorkspaceResolver(root, files, config) };
        }
        return inventory;
    }
    // 1. Check newly added local/alias/workspace imports that point to non-existent files on disk.
    for (const change of changes) {
        if (change.status === "deleted")
            continue;
        if (!SUPPORTED_GRAPH_LANGS.has(change.language))
            continue;
        const addedLineNums = new Set(change.addedLines.map((l) => l.line));
        for (const imp of parseImportsForLang(change.after, change.language)) {
            if (!addedLineNums.has(imp.line))
                continue;
            if (/\.(css|scss|less|svg|png|jpg|jpeg|webp|gif|woff2?)$/i.test(imp.specifier))
                continue;
            const { resolved, isLocalExpectation } = resolveImportForLang(root, change.path, imp.specifier, change.language, workspace().resolver);
            if (isLocalExpectation && !resolved) {
                // The dependency graph deliberately omits generated files. An explicit
                // relative import of an existing build artifact still resolves.
                if (imp.specifier.startsWith(".")) {
                    const disk = change.language === "py"
                        ? resolvePythonImport(root, change.path, imp.specifier)
                        : resolveRelativeImport(root, change.path, imp.specifier);
                    if (disk && isIgnoredPath(disk, config.ignore))
                        continue;
                }
                findings.push({
                    detector: "blast-radius",
                    rule: "broken-local-import",
                    severity: "error",
                    file: change.path,
                    line: imp.line,
                    message: `Local/workspace import '${imp.specifier}' does not resolve to any file on disk.`,
                    suggestion: "Fix the import path or create the missing module.",
                });
            }
        }
    }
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
    // Read all supported project files once and collect barrel re-export edges.
    const { files: projectFiles, resolver } = workspace();
    const fileContents = new Map();
    const reExportEdgesByTarget = new Map();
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
        fileContents.set(rel, { lang, content });
        if (lang === "ts" || lang === "js") {
            for (const edge of parseJsTsReExports(content)) {
                const resolved = resolveJsTsImport(root, rel, edge.specifier, resolver).resolved ??
                    guessDeletedTarget(root, rel, edge.specifier, lang, breakingFiles, resolver);
                if (!resolved)
                    continue;
                const list = reExportEdgesByTarget.get(resolved) ?? [];
                list.push({
                    fromFile: rel,
                    targetFile: resolved,
                    exportAll: edge.exportAll,
                    mappings: edge.mappings,
                });
                reExportEdgesByTarget.set(resolved, list);
            }
        }
    }
    // Propagate broken symbols upward through barrel files (export * from / export { x } from).
    const propQueue = [...breakingFiles.keys()];
    const propRounds = new Map();
    while (propQueue.length > 0) {
        const target = propQueue.shift();
        const rounds = propRounds.get(target) ?? 0;
        if (rounds > 8)
            continue;
        propRounds.set(target, rounds + 1);
        const targetBreakage = breakingFiles.get(target);
        if (!targetBreakage)
            continue;
        const inboundBarrels = reExportEdgesByTarget.get(target);
        if (!inboundBarrels)
            continue;
        for (const barrelEdge of inboundBarrels) {
            const barrelFile = barrelEdge.fromFile;
            const barrelData = fileContents.get(barrelFile);
            const barrelDirectExports = barrelData
                ? extractExports(barrelData.content, barrelData.lang)
                : new Map();
            let barrelBreakage = breakingFiles.get(barrelFile);
            let changed = false;
            const ensureBarrel = () => {
                if (!barrelBreakage) {
                    barrelBreakage = { removedExports: new Set(), increasedArity: new Map() };
                    breakingFiles.set(barrelFile, barrelBreakage);
                }
                return barrelBreakage;
            };
            if (barrelEdge.exportAll) {
                for (const removed of targetBreakage.removedExports) {
                    if (!barrelDirectExports.has(removed) && !barrelBreakage?.removedExports.has(removed)) {
                        ensureBarrel().removedExports.add(removed);
                        changed = true;
                    }
                }
                for (const [fn, arity] of targetBreakage.increasedArity) {
                    if (!barrelDirectExports.has(fn) && !barrelBreakage?.increasedArity.has(fn)) {
                        ensureBarrel().increasedArity.set(fn, arity);
                        changed = true;
                    }
                }
            }
            else {
                for (const { imported, exported } of barrelEdge.mappings) {
                    if (targetBreakage.removedExports.has(imported) &&
                        !barrelBreakage?.removedExports.has(exported)) {
                        ensureBarrel().removedExports.add(exported);
                        changed = true;
                    }
                    const arity = targetBreakage.increasedArity.get(imported);
                    if (arity && !barrelBreakage?.increasedArity.has(exported)) {
                        ensureBarrel().increasedArity.set(exported, arity);
                        changed = true;
                    }
                }
            }
            if (changed) {
                propQueue.push(barrelFile);
            }
        }
    }
    for (const [rel, { lang, content }] of fileContents) {
        const lines = splitLines(content);
        for (const imp of parseImportsForLang(content, lang)) {
            const resolved = resolveImportForLang(root, rel, imp.specifier, lang, resolver).resolved ??
                guessDeletedTarget(root, rel, imp.specifier, lang, breakingFiles, resolver);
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
                        message: `Imports '${sym}' from '${resolved}' (via '${imp.specifier}'), but '${sym}' was removed or renamed.`,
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
