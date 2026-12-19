import { version } from "../../package.js";
import path from "node:path";
import type { FileChange, Finding } from "../../types.js";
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

interface AddedDependency {
  ecosystem: "npm" | "pypi";
  name: string;
  line: number;
}

function parsePackageJsonDeps(content: string): Set<string> {
  const deps = new Set<string>();
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    for (const section of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      const obj = parsed[section];
      if (obj && typeof obj === "object") {
        for (const key of Object.keys(obj as Record<string, unknown>)) {
          deps.add(key);
        }
      }
    }
  } catch {
    return deps;
  }
  return deps;
}

function findLineForText(content: string, needle: string): number {
  const lines = splitLines(content);
  for (let i = 0; i < lines.length; i++) {
    if ((lines[i] ?? "").includes(needle)) return i + 1;
  }
  return 1;
}

function parseRequirementsTxt(content: string): Map<string, number> {
  const deps = new Map<string, number>();
  const lines = splitLines(content);
  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? "").replace(/#.*$/, "").trim();
    if (!raw || raw.startsWith("-") || raw.startsWith("git+") || raw.includes("://")) continue;
    const name = raw.split(/[\s[<>=!~;]/)[0]?.trim();
    if (name) deps.set(name, i + 1);
  }
  return deps;
}

function parsePyprojectDeps(content: string): Map<string, number> {
  const deps = new Map<string, number>();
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
        if (name) deps.set(name, i + 1);
      }
      if (line.includes("]")) inDeps = false;
    }
  }
  return deps;
}

function extractAddedDependencies(change: FileChange): AddedDependency[] {
  const base = path.basename(change.path).toLowerCase();
  const added: AddedDependency[] = [];

  if (base === "package.json") {
    const afterDeps = parsePackageJsonDeps(change.after);
    const beforeDeps = change.before ? parsePackageJsonDeps(change.before) : new Set<string>();
    for (const pkg of afterDeps) {
      if (!beforeDeps.has(pkg)) {
        added.push({
          ecosystem: "npm",
          name: pkg,
          line: findLineForText(change.after, `"${pkg}"`),
        });
      }
    }
  } else if (base === "requirements.txt" || /^requirements[-_.].*\.txt$/.test(base)) {
    const afterDeps = parseRequirementsTxt(change.after);
    const beforeDeps = change.before ? parseRequirementsTxt(change.before) : new Map<string, number>();
    for (const [pkg, line] of afterDeps) {
      if (!beforeDeps.has(pkg)) {
        added.push({ ecosystem: "pypi", name: pkg, line });
      }
    }
  } else if (base === "pyproject.toml") {
    const afterDeps = parsePyprojectDeps(change.after);
    const beforeDeps = change.before ? parsePyprojectDeps(change.before) : new Map<string, number>();
    for (const [pkg, line] of afterDeps) {
      if (!beforeDeps.has(pkg)) {
        added.push({ ecosystem: "pypi", name: pkg, line });
      }
    }
  }

  return added;
}

async function checkRegistryExists(ecosystem: "npm" | "pypi", pkg: string): Promise<"exists" | "missing" | "unknown"> {
  const url =
    ecosystem === "npm"
      ? `https://registry.npmjs.org/${encodeURIComponent(pkg)}`
      : `https://pypi.org/pypi/${encodeURIComponent(pkg)}/json`;

  try {
    const res = await fetch(url, {
      method: "HEAD",
      signal: AbortSignal.timeout(2500),
      headers: { "User-Agent": `redhand-cli/${version}` },
    });
    if (res.status === 404) return "missing";
    if (res.ok || res.status === 405) return "exists";
    return "unknown";
  } catch {
    return "unknown";
  }
}

export async function detectPhantomPackages(
  changes: FileChange[],
  verifyOnline: boolean,
): Promise<Finding[]> {
  const findings: Finding[] = [];
  const toCheckOnline: Array<{ dep: AddedDependency; file: string }> = [];

  for (const change of changes) {
    if (change.status === "deleted") continue;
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

      const valid =
        dep.ecosystem === "npm" ? VALID_NPM_NAME.test(dep.name) : VALID_PYPI_NAME.test(dep.name);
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
    const results = await Promise.all(
      batch.map(async (item) => ({
        ...item,
        status: await checkRegistryExists(item.dep.ecosystem, item.dep.name),
      })),
    );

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
