import { loadConfig } from "../config.js";
import { detectBlastRadius } from "./detectors/blastRadius.js";
import { detectHollowStubs } from "./detectors/hollowStubs.js";
import { detectPhantomPackages } from "./detectors/phantomPackages.js";
import { detectSecretSafety } from "./detectors/secretSafety.js";
import { detectTestTampering } from "./detectors/testTampering.js";
import { detectTypeMuzzling } from "./detectors/typeMuzzling.js";
import { applyWaivers } from "./waivers.js";
import { resolveWorkspaceChanges } from "./workspace.js";
function computeScore(errors, warnings) {
    const penalty = errors * 20 + warnings * 6;
    return Math.max(0, 100 - penalty);
}
function dedupeFindings(findings) {
    const seen = new Set();
    const unique = [];
    for (const f of findings) {
        const key = `${f.file}:${f.line}:${f.rule}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        unique.push(f);
    }
    return unique.sort((a, b) => {
        if (a.severity !== b.severity)
            return a.severity === "error" ? -1 : 1;
        if (a.file !== b.file)
            return a.file.localeCompare(b.file);
        return a.line - b.line;
    });
}
export async function runCheck(options) {
    const started = Date.now();
    const initialConfig = loadConfig(options.cwd);
    const { mode, root, changes } = resolveWorkspaceChanges(options.cwd, initialConfig, options.mode ?? "auto", options.baseRef, options.sessionId, options.files, options.gitSessionScoped ?? false);
    const config = root !== options.cwd ? loadConfig(root) : initialConfig;
    const verifyPackages = options.verifyPackages ?? config.verifyPackages;
    const failOnWarn = options.failOnWarn ?? config.failOnWarn;
    const disabledDetectors = new Set(config.disabledDetectors);
    const disabledRules = new Set(config.disabledRules);
    const rawFindings = [];
    for (const change of changes) {
        if (!disabledDetectors.has("test-tampering")) {
            rawFindings.push(...detectTestTampering(change));
        }
        if (!disabledDetectors.has("type-muzzling")) {
            rawFindings.push(...detectTypeMuzzling(change));
        }
        if (!disabledDetectors.has("hollow-stubs")) {
            rawFindings.push(...detectHollowStubs(change));
        }
        if (!disabledDetectors.has("secret-safety")) {
            rawFindings.push(...detectSecretSafety(change));
        }
    }
    if (!disabledDetectors.has("blast-radius") && changes.length > 0) {
        rawFindings.push(...detectBlastRadius(root, changes, config));
    }
    if (!disabledDetectors.has("phantom-packages") && changes.length > 0) {
        rawFindings.push(...(await detectPhantomPackages(changes, verifyPackages)));
    }
    const afterWaivers = disabledDetectors.has("waiver")
        ? rawFindings
        : applyWaivers(changes, rawFindings, { agentMode: options.agentMode ?? false });
    const filtered = dedupeFindings(afterWaivers.filter((f) => !disabledRules.has(f.rule)));
    const errors = filtered.filter((f) => f.severity === "error").length;
    const warnings = filtered.filter((f) => f.severity === "warn").length;
    const passed = errors === 0 && (!failOnWarn || warnings === 0);
    return {
        mode,
        root,
        filesChecked: changes.length,
        findings: filtered,
        errors,
        warnings,
        score: computeScore(errors, warnings),
        passed,
        durationMs: Date.now() - started,
    };
}
