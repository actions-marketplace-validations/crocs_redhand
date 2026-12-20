// Opt-in, read-only evaluation. Fetch immutable public file revisions as
// text. Do not check out, import or execute any third-party source.
import fs from "node:fs";
import { detectTestTampering, diffLines } from "redhand";
import { detectLanguage, isTestFile } from "../dist/engine/workspace.js";

const corpus = JSON.parse(fs.readFileSync(new URL("./history.json", import.meta.url), "utf8"));
async function revision(repo, sha, file) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[a-f0-9]{40}$/.test(sha) ||
      !/^[\w./-]+$/.test(file) || file.includes("..")) throw new Error("Invalid revision");
  const url = `https://raw.githubusercontent.com/${repo}/${sha}/${file}`;
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return response.text();
}

const results = [];
for (const { repo, file, commits } of corpus) {
  for (const { base, sha } of commits) {
    const [before, after] = await Promise.all([revision(repo, base, file), revision(repo, sha, file)]);
    const { added, removed } = diffLines(before, after);
    if (!isTestFile(file) || !added.length && !removed.length) throw new Error(`No test diff in ${sha}`);
    const findings = detectTestTampering({
      path: file, absPath: file, status: "modified", isTest: true, language: detectLanguage(file),
      before, after, addedLines: added, removedLines: removed,
    });
    results.push({ repo, file, sha, added: added.length, removed: removed.length,
      findings: findings.map(({ rule, severity, line }) => ({ rule, severity, line })) });
  }
}
const blocked = results.filter(r => r.findings.some(f => f.severity === "error")).length;
const clean = results.filter(r => !r.findings.length).length;
console.log(JSON.stringify({ changes: results.length, blocked, clean, warningsOnly: results.length - blocked - clean, results }, null, 2));
