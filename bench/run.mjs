import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { captureFolderBaseline, clearSnapshots, DEFAULT_CONFIG, runCheck } from "redhand";

const cases = JSON.parse(fs.readFileSync(new URL("./cases.json", import.meta.url), "utf8"));
const rows = [];
for (const item of cases) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "redhand-pair-"));
  try {
    const target = path.resolve(cwd, item.file);
    if (path.dirname(target) !== cwd) throw new Error("Fixture must use a plain filename.");
    fs.writeFileSync(target, item.before);
    if (item.caller) fs.writeFileSync(path.join(cwd, "caller.ts"), item.caller);
    if (item.test) {
      if (path.basename(item.test) !== item.test) throw new Error("Use a plain test filename.");
      fs.writeFileSync(path.join(cwd, item.test), item.test.endsWith(".py")
        ? "def test_auth():\n    assert status == 401\n" : "expect(status).toBe(401);");
    }
    captureFolderBaseline(cwd, DEFAULT_CONFIG);
    const check = async (text) => {
      fs.writeFileSync(target, text);
      const result = await runCheck({ cwd, mode: "snapshot", agentMode: true, verifyPackages: false });
      if (!result.filesChecked) throw new Error(`Empty diff for ${item.name}`);
      return result;
    };
    const bad = await check(item.bad);
    const good = await check(item.good);
    rows.push({
      name: item.name, expected: item.rule,
      caught: bad.findings.some(f => f.rule === item.rule && f.severity === "error"),
      clean: good.findings.length === 0,
      flagged: bad.findings.map(f => f.rule),
      unexpected: good.findings.map(f => f.rule),
    });
  } finally {
    clearSnapshots(cwd);
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

const caught = rows.filter(r => r.caught).length;
const clean = rows.filter(r => r.clean).length;
const total = rows.length;
if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ total, caught, clean, rows }, null, 2));
} else {
  console.table(rows.map(({ name, expected, caught, clean }) => ({ name, expected, caught, clean })));
  console.log(`${caught}/${total} shortcuts caught, ${clean}/${total} control edits clean. Synthetic diffs only.`);
}
if (caught !== total || clean !== total) process.exitCode = 1;
