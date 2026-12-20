export { DEFAULT_CONFIG, DEFAULT_IGNORE, isIgnoredPath, loadConfig } from "./config.js";
export { diffLines } from "./engine/diff.js";
export {
  analyzeBlastRadius,
  buildWorkspaceResolver,
  detectBlastRadius,
  parseJsoncSafe,
  resolveJsTsImport,
} from "./engine/detectors/blastRadius.js";
export { detectHollowStubs } from "./engine/detectors/hollowStubs.js";
export { detectPhantomPackages } from "./engine/detectors/phantomPackages.js";
export { detectSecretSafety } from "./engine/detectors/secretSafety.js";
export { detectTestDiscovery } from "./engine/detectors/testDiscovery.js";
export { detectTestTampering } from "./engine/detectors/testTampering.js";
export { detectTypeMuzzling } from "./engine/detectors/typeMuzzling.js";
export { runCheck } from "./engine/runner.js";
export { applyWaivers, parseWaiverDirective } from "./engine/waivers.js";
export {
  captureFolderBaseline,
  clearSnapshots,
  collectFullScan,
  collectGitChanges,
  collectSnapshotChanges,
  detectGitRoot,
  hasSnapshots,
  recordFileSnapshot,
  resolveWorkspaceChanges,
} from "./engine/workspace.js";
export {
  formatAgentFeedback,
  formatMarkdown,
  formatSarif,
  formatTerminal,
} from "./format.js";
export type {
  CheckMode,
  CheckOptions,
  CheckResult,
  DetectorId,
  FileChange,
  FileStatus,
  Finding,
  Language,
  LineDiff,
  RedhandConfig,
  Severity,
  TestCollection,
  SkippedFile,
} from "./types.js";
