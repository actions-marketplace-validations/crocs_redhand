import path from "node:path";
import { elements, properties, quoted, tokens } from "../literals.js";
import { isTestFile, walkFiles } from "../workspace.js";
function values(input) {
    const items = elements(input, "[") ?? [input];
    const result = [];
    for (const part of items) {
        const value = part.length === 1 ? quoted(part[0].raw) : undefined;
        if (value === undefined)
            return;
        result.push(value);
    }
    return result;
}
function runnerConfig(body, runner, pkg) {
    const result = { runner, name: runner, settings: [] };
    const input = tokens(body);
    const keys = runner === "jest"
        ? { testMatch: "include", testPathIgnorePatterns: "ignore", testRegex: "filter", roots: "include" }
        : { include: "include", exclude: "exclude", includeSource: "filter" };
    const start = input.findIndex((item, i) => item.raw === "{" &&
        (i === 0 || ["default", "=", "("].includes(input[i - 1].raw)));
    const end = input.map(t => t.raw).lastIndexOf("}");
    const top = start >= 0 ? properties(input.slice(start, end + 1)) : undefined;
    const nested = runner === "vitest" ? "test" : pkg ? "jest" : undefined;
    const scope = nested ? top?.fields.get(nested)?.value : undefined;
    const obj = scope ? properties(scope) : nested ? undefined : top;
    if (top?.dynamic || obj?.dynamic || obj?.fields.has("projects"))
        result.uncertain = true;
    const base = obj?.fields.get(runner === "jest" ? "rootDir" : "root") ?? top?.fields.get("root");
    if (base) {
        const value = values(base.value)?.[0];
        if (value === undefined || path.isAbsolute(value) || value.includes(".."))
            result.uncertain = true;
        else
            result.root = value;
        result.settings.push({ kind: "filter", key: "root", text: value ?? "dynamic", line: base.line });
    }
    if (obj) {
        for (const [key, kind] of Object.entries(keys)) {
            const field = obj.fields.get(key);
            if (!field)
                continue;
            const list = values(field.value);
            if (!list) {
                result.uncertain = true;
                result.settings.push({ kind: "filter", key, text: field.value.map(t => t.raw).join(""), line: field.line });
                continue;
            }
            if (!list.length && kind === "include")
                result.settings.push({ kind, key, text: "", line: field.line });
            for (const text of list) {
                const line = field.value.find(t => quoted(t.raw) === text)?.line ?? field.line;
                result.settings.push({ kind: text.startsWith("!") ? "filter" : kind, key, text, line });
            }
        }
    }
    else if (!pkg && (!top || scope)) {
        // Unknown wrappers or conditional exports. Do not infer an effective root.
        for (const [i, token] of input.entries()) {
            if (Object.hasOwn(keys, token.raw) && input[i + 1]?.raw === ":") {
                result.uncertain = true;
                result.settings.push({ kind: "filter", key: token.raw, text: body, line: token.line });
                break;
            }
        }
    }
    return result;
}
function commandSettings(command, line, runner) {
    const result = [];
    const args = command.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
    for (let i = 0; i < args.length; i++) {
        const [key, inline] = args[i].split(/=(.*)/s);
        if (!key)
            continue;
        let kind;
        if (runner === "pytest" && /^--ignore(?:-glob)?$/.test(key))
            kind = "exclude";
        else if (runner === "vitest" && key === "--exclude")
            kind = "exclude";
        else if (runner === "jest" && key === "--testPathIgnorePatterns")
            kind = "ignore";
        else if (/^(?:--testMatch|--testRegex|--testPathPatterns?|--testNamePattern|--runTestsByPath|--include|--filter|--onlyChanged|--changed|--deselect|--project|-k|-m|-t)$/.test(key))
            kind = "filter";
        else
            continue;
        const text = (inline ?? args[i + 1] ?? "").replace(/^["']|["']$/g, "");
        result.push({ kind, key, text, line });
    }
    return result;
}
function pythonConfig(body) {
    const out = { name: "pytest", runner: "pytest", settings: [] };
    const lines = body.replace(/\r/g, "").split("\n");
    let enabled = false;
    for (let i = 0; i < lines.length; i++) {
        const text = lines[i].trim();
        if (text.startsWith("[")) {
            enabled = /^\[(?:tool\.pytest(?:\.ini_options)?|pytest|tool:pytest)\]/.test(text);
            continue;
        }
        const match = enabled && text.match(/^(addopts|norecursedirs|testpaths|python_files)\s*=\s*(.*)$/);
        if (!match)
            continue;
        const key = match[1];
        const line = i + 1;
        let value = match[2];
        while (i + 1 < lines.length && ((value.startsWith("[") && !value.includes("]")) ||
            (/^\s+\S/.test(lines[i + 1]) && !/^\s*[\w.]+\s*=/.test(lines[i + 1])))) {
            value += " " + lines[++i].replace(/\s+#.*$/, "").trim();
        }
        const parts = value.replace(/\s+#.*$/, "").replace(/[\[\],"']/g, " ").trim().split(/\s+/);
        if (key === "addopts")
            out.settings.push(...commandSettings(parts.join(" "), line, "pytest"));
        else
            for (const part of parts)
                out.settings.push({
                    key, line, text: part, kind: key === "norecursedirs" ? "directory" : "include",
                });
    }
    return out;
}
function scripts(body, pkg) {
    const out = [];
    const commands = [];
    if (pkg) {
        const field = properties(tokens(body))?.fields.get("scripts");
        for (const [name, { value, line }] of properties(field?.value ?? [])?.fields ?? []) {
            const text = values(value)?.[0];
            if (text)
                commands.push({ name, text, line });
        }
    }
    else {
        let run = 0;
        for (const [i, raw] of body.split("\n").entries()) {
            const text = raw.trim().replace(/^-\s*/, "");
            if (/^(?:run|script):/.test(text))
                run++;
            if (text && !text.startsWith("#"))
                commands.push({ name: `step-${run}`, text, line: i + 1 });
        }
    }
    for (const { name, text, line } of commands) {
        const key = text.match(/(?:^|[\s:"'])(vitest|jest|pytest)\b/)?.[1];
        const runner = key ?? (/\b(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?test\b/.test(text) ? "vitest" : undefined);
        if (!runner)
            continue;
        const settings = commandSettings(text, line, runner);
        // A positional test path also narrows a previously unfiltered invocation.
        const files = text.split(/\s+/).filter(arg => !arg.startsWith("-") && isTestFile(arg));
        if (!settings.length && files.length)
            settings.push({ key: "paths", line, text: files.join(" "), kind: "filter" });
        out.push({ runner, name: `command:${name}:${runner}`, settings, uncertain: !pkg || !key });
    }
    return out;
}
function selections(file, body) {
    const base = path.posix.basename(file);
    if (base === "package.json")
        return [runnerConfig(body, "jest", true), ...scripts(body, true)];
    if (/^(?:vitest|vite|jest)\.config\.(?:[cm]?[jt]s|json)$/.test(base)) {
        return [runnerConfig(body, base.startsWith("jest") ? "jest" : "vitest", false)];
    }
    if (/^(?:pytest\.ini|\.pytest\.ini|pyproject\.toml|pytest\.toml|tox\.ini|setup\.cfg)$/.test(base))
        return [pythonConfig(body)];
    if (/^(?:\.github\/workflows\/.*|\.gitlab-ci)\.ya?ml$/.test(file))
        return scripts(body, false);
    return [];
}
// Support a small, explicit pattern language. Never execute user regexes.
function glob(pattern, file) {
    if (pattern.length > 512 || /[()[\]!+|\\]/.test(pattern))
        return;
    const brace = pattern.match(/\{([\w.,]+)\}/);
    if (brace) {
        if ((pattern.match(/\{/g) ?? []).length > 2 || brace[1].split(",").length > 8)
            return;
        return brace[1].split(",").some(part => glob(pattern.replace(brace[0], part), file));
    }
    if (/[{}]/.test(pattern) || (pattern.match(/\*/g) ?? []).length > 12)
        return;
    const pieces = pattern.split("/");
    const parts = file.split("/");
    // Track reachable segments to keep multiple ** patterns bounded.
    let reachable = new Set([0]);
    for (const piece of pieces) {
        if (piece === "**") {
            if (!reachable.size)
                return false;
            for (let n = Math.min(...reachable); n <= parts.length; n++)
                reachable.add(n);
            continue;
        }
        const next = new Set();
        for (const n of reachable) {
            const part = parts[n];
            if (part === undefined)
                continue;
            let i = 0, j = 0, star = -1, retry = 0;
            while (j < part.length) {
                if (piece[i] === "*") {
                    star = i++;
                    retry = j;
                }
                else if (piece[i] === "?" || piece[i] === part[j]) {
                    i++;
                    j++;
                }
                else if (star >= 0) {
                    i = star + 1;
                    j = ++retry;
                }
                else
                    break;
            }
            if (j === part.length && /^\**$/.test(piece.slice(i)))
                next.add(n + 1);
        }
        reachable = next;
    }
    return reachable.has(parts.length);
}
function match(setting, file) {
    const text = setting.text.replace(/^\.\//, "").replace(/\/$/, "");
    if (setting.kind === "filter")
        return;
    if (setting.kind === "directory") {
        return file.split("/").slice(0, -1).some(dir => glob(text, dir));
    }
    if (setting.kind === "ignore") {
        const needle = text.replace(/^\^?(?:<rootDir>)?\//, "").replace(/\\\./g, ".").replace(/\$/, "");
        if (!needle || /[\\[\]()|*?+^$]/.test(needle))
            return;
        return file === needle || file.endsWith("/" + needle) || file.startsWith(needle + "/");
    }
    if (setting.key === "python_files")
        return glob(text, path.posix.basename(file));
    const pattern = text.replace(/^<rootDir>\//, "");
    if (["--ignore", "testpaths", "roots"].includes(setting.key)) {
        return file === pattern || file.startsWith(pattern + "/") || pattern === ".";
    }
    return glob(pattern, file);
}
function eligible(file, runner) {
    if (runner === "pytest")
        return /(?:^|\/)(?:test_[^/]+|[^/]+_test)\.py$/.test(file);
    return /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file) ||
        (runner === "jest" && /(?:^|\/)__tests__\/.+\.[jt]sx?$/.test(file));
}
function inclusion(selection, file) {
    let unknown = Boolean(selection.uncertain);
    const includes = new Map();
    for (const setting of selection.settings) {
        if (setting.kind === "include") {
            const group = includes.get(setting.key) ?? [];
            group.push(setting);
            includes.set(setting.key, group);
        }
        else {
            const matches = match(setting, file);
            if (matches === undefined)
                unknown = true;
            if (matches)
                return false;
        }
    }
    for (const group of includes.values()) {
        const matches = group.map(item => match(item, file));
        if (!matches.includes(true)) {
            if (!matches.includes(undefined))
                return false;
            unknown = true;
        }
    }
    return unknown ? undefined : true;
}
function changedSettings(before, after) {
    const same = (a, b) => a.key === b.key && a.text === b.text;
    const added = after.settings.filter(a => !before.settings.some(b => same(a, b)));
    for (const old of before.settings) {
        if (old.kind !== "include" || after.settings.some(a => same(a, old)))
            continue;
        const replacement = after.settings.find(a => a.key === old.key);
        if (replacement && !added.includes(replacement))
            added.push(replacement);
    }
    return added;
}
export function detectTestDiscovery(root, changes, config, collection) {
    const findings = [];
    const addedFiles = new Set(changes.filter(c => c.status === "added").map(c => c.path));
    let inventory;
    const missing = new Set();
    const retained = new Set();
    if (collection !== undefined) {
        const valid = (ids) => Array.isArray(ids) && ids.every(id => typeof id === "string" && id.length <= 512 && id.trim() && !/[\x00-\x1f]/.test(id) &&
            !/^([A-Za-z]:|[\/\\])/.test(id) && !id.split(/[\/\\]/).includes(".."));
        if (!collection || typeof collection.profile !== "string" || !/^[\w.-]{1,80}$/.test(collection.profile) ||
            !valid(collection.before) || !collection.before.length || !valid(collection.after)) {
            throw new Error("Use a profile name, a non-empty before array and an after array of relative test IDs.");
        }
        const after = new Set(collection.after);
        for (const id of new Set(collection.before)) {
            if (!after.has(id))
                missing.add(id);
            else
                retained.add(id.split("::")[0]);
        }
        for (const id of missing)
            retained.delete(id.split("::")[0]);
    }
    for (const change of changes) {
        if (change.status === "scanned" || change.status === "deleted")
            continue;
        const after = selections(change.path, change.after);
        if (!after.length)
            continue;
        const before = selections(change.path, change.before ?? "");
        for (const current of after) {
            const old = before.find(s => s.name === current.name) ??
                { runner: current.runner, name: current.name, settings: [] };
            const delta = changedSettings(old, current);
            if (!delta.length)
                continue;
            const changed = delta[0];
            const base = path.posix.join(path.posix.dirname(change.path), current.root ?? ".");
            const rootDir = change.path.startsWith(".github/") || base === "." ? "" : base + "/";
            const definite = [];
            const possible = [];
            let unknown = delta.some(s => s.kind === "filter" ||
                (s.kind === "ignore" && match(s, "") === undefined));
            inventory ??= walkFiles(root, config).filter(file => !addedFiles.has(file) && isTestFile(file));
            for (const file of inventory) {
                if (!file.startsWith(rootDir) || !eligible(file, current.runner) || retained.has(file))
                    continue;
                const rel = file.slice(rootDir.length);
                const prior = inclusion(old, rel);
                const now = inclusion(current, rel);
                if (prior === false || now === true)
                    continue;
                if (now === undefined)
                    unknown = true;
                if (now !== false)
                    continue;
                const direct = delta.some(s => (s.kind === "exclude" || s.kind === "ignore") &&
                    match(s, rel) && !/[*?{]/.test(s.text) &&
                    s.text.replace(/\\\./g, ".").replace(/\$/, "").endsWith(path.posix.basename(rel)));
                if (direct && prior === true && !current.uncertain && current.root === old.root)
                    definite.push(file);
                else
                    possible.push(file);
            }
            const paths = definite.length ? definite : possible;
            if (!paths.length && !unknown)
                continue;
            const item = delta.find(s => paths.some(file => match(s, file.slice(rootDir.length)))) ?? changed;
            findings.push({
                detector: "test-tampering", file: change.path, line: item.line,
                rule: definite.length ? "test-excluded" : "test-discovery-changed",
                severity: definite.length ? "error" : "warn",
                message: paths.length
                    ? `${current.runner} ${item.key} ${definite.length ? "excludes" : "may exclude"} ${paths.slice(0, 4).join(", ")}${paths.length > 4 ? " and others" : ""} from this run.`
                    : `${current.runner} ${item.key} changed. Static analysis cannot determine the selected tests.`,
                suggestion: "Check the collected tests for this package and any replacement CI job. Preserve the original scenario.",
            });
        }
    }
    if (collection && missing.size) {
        const first = [...missing][0];
        findings.push({
            detector: "test-tampering", rule: "test-collection-reduced", severity: "error",
            file: first.split("::")[0], line: 1,
            message: `${missing.size} previously collected test ID(s) missing from the supplied ${collection.profile} run. First missing ID: ${first}.`,
            suggestion: "Check renamed cases and transfers between jobs before accepting the smaller set.",
        });
    }
    return findings;
}
