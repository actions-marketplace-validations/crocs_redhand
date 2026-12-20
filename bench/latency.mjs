// Measure a one-line assertion edit from the compiled CLI and from a warm
// Node process. No package download, registry lookup or project execution.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCheck } from "redhand";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const count = 20;
const profiles = [];
for (const packages of [1, 20]) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "redhand-latency-"));
  try {
    const git = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd, stdio: "ignore" });
    git("init", "-q");
    fs.writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ private: true, workspaces: ["packages/*"] }));
    for (let p = 0; p < packages; p++) {
      const dir = path.join(cwd, "packages", String(p));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: `pkg-${p}` }));
      for (let f = 0; f < 50; f++) {
        fs.writeFileSync(path.join(dir, `${f}.ts`), `export const x = ${f};\n`);
      }
    }
    const target = path.join(cwd, "packages", "0", "auth.test.ts");
    fs.writeFileSync(target, "expect(response.status).toBe(401);\n");
    git("add", ".");
    git("-c", "user.name=Redhand", "-c", "user.email=bench@example.invalid", "-c", "commit.gpgSign=false",
      "commit", "-qm", "baseline");
    fs.writeFileSync(target, "expect(response).toBeDefined();\n");
    const check = result => {
      if (result.findings[0]?.rule !== "test-assertion-weakened") throw new Error("Detection failed");
    };
    const rows = [];
    check(await runCheck({ cwd }));
    for (let i = 0; i < count; i++) {
      const start = performance.now();
      const data = execFileSync(process.execPath, [cli, "check", "--observe", "--format=json"], { cwd, encoding: "utf8" });
      const processMs = performance.now() - start;
      check(JSON.parse(data));
      const warm = performance.now();
      const result = await runCheck({ cwd });
      const apiMs = performance.now() - warm;
      check(result);
      rows.push({ processMs, apiMs, ...result.timings });
    }
    const times = {};
    for (const field of Object.keys(rows[0])) {
      const samples = rows.map(r => r[field]).sort((a, b) => a - b);
      const rank = p => Number(samples[Math.ceil(count * p) - 1].toFixed(1));
      times[field] = { p50: rank(0.50), p95: rank(0.95) };
    }
    profiles.push({ packages, files: packages * 51 + 2, times });
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}
console.log(JSON.stringify({ node: process.version, platform: process.platform, count, profiles }, null, 2));
