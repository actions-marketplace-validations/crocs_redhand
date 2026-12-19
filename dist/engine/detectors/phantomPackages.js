import { version } from "../../package.js";
import path from "node:path";
import { splitLines } from "../diff.js";
const PLACEHOLDER_PACKAGES = new Set([
    "your-package",
    "your-package-name",
    "my-package",
    "my-lib",
    "example-pkg",
    "example-package",
    "placeholder-pkg",
    "package-name",
    "some-package",
    "fake-package",
    "foo-bar-baz",
    "insert-package-here",
]);
const VALID_NPM_NAME = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const VALID_PYPI_NAME = /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/;
function parsePackageJsonDeps(content) {
    const deps = new Set();
    try {
        const parsed = JSON.parse(content);
        for (const section of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
            const obj = parsed[section];
            if (obj && typeof obj === "object") {
                for (const key of Object.keys(obj)) {
                    deps.add(key);
                }
            }
        }
    }
    catch {
        return deps;
    }
    return deps;
}
function findLineForText(content, needle) {
    const lines = splitLines(content);
    for (let i = 0; i < lines.length; i++) {
        if ((lines[i] ?? "").includes(needle))
            return i + 1;
    }
    return 1;
}
function parseRequirementsTxt(content) {
    const deps = new Map();
    const lines = splitLines(content);
    for (let i = 0; i < lines.length; i++) {
        const raw = (lines[i] ?? "").replace(/#.*$/, "").trim();
        if (!raw || raw.startsWith("-") || raw.startsWith("git+") || raw.includes("://"))
            continue;
        const name = raw.split(/[\s[<>=!~;]/)[0]?.trim();
        if (name)
            deps.set(name, i + 1);
    }
    return deps;
}
function parsePyprojectDeps(content) {
    const deps = new Map();
    const lines = splitLines(content);
    let inDeps = false;
    for (let i = 0; i < lines.length; i++) {
        const line = (lines[i] ?? "").trim();
        if (/^dependencies\s*=\s*\[/.test(line)) {
            inDeps = true;
        }
        if (inDeps) {
            const matches = line.matchAll(/["']([^"']+)["']/g);
            for (const m of matches) {
                const spec = m[1]?.trim() ?? "";
                const name = spec.split(/[\s[<>=!~;]/)[0]?.trim();
                if (name)
                    deps.set(name, i + 1);
            }
            if (line.includes("]"))
                inDeps = false;
        }
    }
    return deps;
}
function extractAddedDependencies(change) {
    const base = path.basename(change.path).toLowerCase();
    const added = [];
    if (base === "package.json") {
        const afterDeps = parsePackageJsonDeps(change.after);
        const beforeDeps = change.before ? parsePackageJsonDeps(change.before) : new Set();
        for (const pkg of afterDeps) {
            if (!beforeDeps.has(pkg)) {
                added.push({
                    ecosystem: "npm",
                    name: pkg,
                    line: findLineForText(change.after, `"${pkg}"`),
                });
            }
        }
    }
    else if (base === "requirements.txt" || /^requirements[-_.].*\.txt$/.test(base)) {
        const afterDeps = parseRequirementsTxt(change.after);
        const beforeDeps = change.before ? parseRequirementsTxt(change.before) : new Map();
        for (const [pkg, line] of afterDeps) {
            if (!beforeDeps.has(pkg)) {
                added.push({ ecosystem: "pypi", name: pkg, line });
            }
        }
    }
    else if (base === "pyproject.toml") {
        const afterDeps = parsePyprojectDeps(change.after);
        const beforeDeps = change.before ? parsePyprojectDeps(change.before) : new Map();
        for (const [pkg, line] of afterDeps) {
            if (!beforeDeps.has(pkg)) {
                added.push({ ecosystem: "pypi", name: pkg, line });
            }
        }
    }
    return added;
}
async function checkRegistryExists(ecosystem, pkg) {
    const url = ecosystem === "npm"
        ? `https://registry.npmjs.org/${encodeURIComponent(pkg)}`
        : `https://pypi.org/pypi/${encodeURIComponent(pkg)}/json`;
    try {
        const res = await fetch(url, {
            method: "HEAD",
            signal: AbortSignal.timeout(2500),
            headers: { "User-Agent": `redhand-cli/${version}` },
        });
        if (res.status === 404)
            return "missing";
        if (res.ok || res.status === 405)
            return "exists";
        return "unknown";
    }
    catch {
        return "unknown";
    }
}
export async function detectPhantomPackages(changes, verifyOnline) {
    const findings = [];
    const toCheckOnline = [];
    for (const change of changes) {
        if (change.status === "deleted")
            continue;
        const deps = extractAddedDependencies(change);
        for (const dep of deps) {
            const lower = dep.name.toLowerCase();
            if (PLACEHOLDER_PACKAGES.has(lower)) {
                findings.push({
                    detector: "phantom-packages",
                    rule: "placeholder-package",
                    severity: "error",
                    file: change.path,
                    line: dep.line,
                    message: `Placeholder package '${dep.name}' was added to ${path.basename(change.path)}.`,
                    suggestion: "Replace it with a real published package name or remove it.",
                });
                continue;
            }
            const valid = dep.ecosystem === "npm" ? VALID_NPM_NAME.test(dep.name) : VALID_PYPI_NAME.test(dep.name);
            if (!valid) {
                findings.push({
                    detector: "phantom-packages",
                    rule: "invalid-package-name",
                    severity: "error",
                    file: change.path,
                    line: dep.line,
                    message: `Package '${dep.name}' is not a valid ${dep.ecosystem} package name.`,
                    suggestion: "Check the spelling and remove hallucinated dependencies.",
                });
                continue;
            }
            if (verifyOnline) {
                toCheckOnline.push({ dep, file: change.path });
            }
        }
    }
    if (verifyOnline && toCheckOnline.length > 0) {
        const batch = toCheckOnline.slice(0, 20);
        const results = await Promise.all(batch.map(async (item) => ({
            ...item,
            status: await checkRegistryExists(item.dep.ecosystem, item.dep.name),
        })));
        for (const r of results) {
            if (r.status === "missing") {
                findings.push({
                    detector: "phantom-packages",
                    rule: `phantom-${r.dep.ecosystem}-package`,
                    severity: "error",
                    file: r.file,
                    line: r.dep.line,
                    message: `Package '${r.dep.name}' does not exist on ${r.dep.ecosystem} (HTTP 404).`,
                    suggestion: "Remove the hallucinated dependency or replace it with a real package.",
                });
            }
        }
    }
    return findings;
}
