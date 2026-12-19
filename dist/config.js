import fs from "node:fs";
import path from "node:path";
export const DEFAULT_IGNORE = [
    "node_modules",
    ".git",
    ".redhand",
    "dist",
    ".test-dist",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".svelte-kit",
    "coverage",
    "vendor",
    "target",
    "__pycache__",
    ".venv",
    "venv",
    ".tox",
    ".mypy_cache",
    ".pytest_cache",
    ".cache",
    "package-lock.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "bun.lockb",
    "Cargo.lock",
    "poetry.lock",
    "go.sum",
];
export const DEFAULT_CONFIG = {
    ignore: DEFAULT_IGNORE,
    disabledDetectors: [],
    disabledRules: [],
    failOnWarn: false,
    verifyPackages: false,
    maxStopBlocks: 3,
    maxFileSizeBytes: 512 * 1024,
};
const CONFIG_FILES = [".redhand.json", "redhand.config.json"];
export function loadConfig(root) {
    for (const name of CONFIG_FILES) {
        const candidate = path.join(root, name);
        if (!fs.existsSync(candidate))
            continue;
        try {
            const raw = JSON.parse(fs.readFileSync(candidate, "utf8"));
            return {
                ignore: [...DEFAULT_IGNORE, ...(Array.isArray(raw.ignore) ? raw.ignore : [])],
                disabledDetectors: Array.isArray(raw.disabledDetectors)
                    ? raw.disabledDetectors
                    : [],
                disabledRules: Array.isArray(raw.disabledRules) ? raw.disabledRules : [],
                failOnWarn: typeof raw.failOnWarn === "boolean" ? raw.failOnWarn : DEFAULT_CONFIG.failOnWarn,
                verifyPackages: typeof raw.verifyPackages === "boolean"
                    ? raw.verifyPackages
                    : DEFAULT_CONFIG.verifyPackages,
                maxStopBlocks: typeof raw.maxStopBlocks === "number" && raw.maxStopBlocks > 0
                    ? raw.maxStopBlocks
                    : DEFAULT_CONFIG.maxStopBlocks,
                maxFileSizeBytes: typeof raw.maxFileSizeBytes === "number" && raw.maxFileSizeBytes > 0
                    ? raw.maxFileSizeBytes
                    : DEFAULT_CONFIG.maxFileSizeBytes,
            };
        }
        catch {
            return { ...DEFAULT_CONFIG };
        }
    }
    return { ...DEFAULT_CONFIG };
}
export function normalizePosix(filePath) {
    return filePath.replace(/\\/g, "/").replace(/^\.\//, "");
}
export function isIgnoredPath(relPath, ignoreList) {
    const norm = normalizePosix(relPath);
    const parts = norm.split("/");
    const base = parts[parts.length - 1] ?? "";
    if (base.endsWith(".min.js") || base.endsWith(".min.css") || base.endsWith(".map")) {
        return true;
    }
    for (const rawPattern of ignoreList) {
        const pattern = normalizePosix(rawPattern).replace(/\/$/, "");
        if (!pattern)
            continue;
        if (pattern.includes("*")) {
            const regexStr = "^" +
                pattern
                    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
                    .replace(/\*\*\/|\*\*|\*/g, (m) => m === "**/" ? "(?:.*/)?" : m === "**" ? ".*" : "[^/]*") +
                "$";
            if (new RegExp(regexStr).test(norm) || new RegExp(regexStr).test(base)) {
                return true;
            }
            continue;
        }
        if (norm === pattern || norm.startsWith(`${pattern}/`) || parts.includes(pattern)) {
            return true;
        }
    }
    return false;
}
