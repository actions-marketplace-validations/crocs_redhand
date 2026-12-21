import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { packageRoot } from "../src/package.js";
import { doctor, runInstall } from "../src/installer/setup.js";
import { compareVersions, digest, notification, verifyDigest } from "../src/installer/releases.js";
import { update } from "../src/installer/update.js";

async function sandbox(fn: (dir: string) => Promise<void>) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "redhand-updater-")));
  // os.homedir() reads the native process environment. Replacing the JS
  // process.env object alone leaves the real home active on Windows.
  const keys = ["HOME", "USERPROFILE", "REDHAND_BACKUP_DIR", "REDHAND_OFFLINE"];
  const original = new Map(keys.map(k => [k, process.env[k]]));
  process.env.HOME = dir;
  process.env.USERPROFILE = dir;
  process.env.REDHAND_BACKUP_DIR = path.join(dir, "backups");
  delete process.env.REDHAND_OFFLINE;
  try {
    assert.equal(fs.realpathSync.native(os.homedir()), dir);
    await fn(dir);
  } finally {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Inject a local release after the transport boundary. No network or actual
// user installations are involved in these fixtures.
function release(dir: string, version: string) {
  const files: Record<string, string> = {
    "dist/cli.js": `// ${version}\n`,
    "skills/redhand/SKILL.md": `---\nname: redhand\n---\n# Redhand\n${version}\n`,
    "package.json": JSON.stringify({ name: "redhand", version }),
    "plugin.json": JSON.stringify({ name: "redhand", version }),
    "rules/AGENTS.md": "# Redhand Integrity Rules\n",
  };
  for (const key of ["hooks.json", "hooks/claude-hooks.json", "hooks/codex-hooks.json", "hooks/cursor-hooks.json"]) {
    files[key] = fs.readFileSync(path.join(packageRoot, key), "utf8");
  }
  const hashes: Record<string, string> = {};
  for (const [file, content] of Object.entries(files)) {
    const dest = path.join(dir, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
    hashes[file] = digest(content);
  }
  const revision = "a".repeat(40);
  fs.writeFileSync(path.join(dir, "portable.json"), JSON.stringify({ version, revision, files: hashes }));
  return revision;
}

it("compares stable versions and caches only voluntary notices, including failures", () => sandbox(async () => {
  assert.ok(compareVersions("1.10.0", "1.9.9") > 0);
  assert.throws(() => compareVersions("1.5.1-rc", "1.5.0"));
  let requests = 0;
  const lookup = async () => { requests++; return "1.10.0"; };
  assert.equal((await notification("1.9.9", lookup)).status, "available");
  assert.equal((await notification("1.10.0", lookup)).cached, true);
  process.env.REDHAND_OFFLINE = "1";
  assert.equal((await notification("1.9.9", lookup)).status, "offline");
  assert.equal(requests, 1);
  delete process.env.REDHAND_OFFLINE;
  fs.writeFileSync(path.join(os.homedir(), ".redhand", "updates", "check.json"), '{"at":0,"latest":null}');
  const fail = async () => { requests++; throw new Error("offline"); };
  assert.equal((await notification("1.9.9", fail)).status, "unavailable");
  assert.equal((await notification("1.9.9", fail)).cached, true);
  assert.equal(requests, 2);
  const data = Buffer.from("payload");
  const sums = digest(data) + "  redhand-portable.zip\n";
  verifyDigest(data, sums);
  assert.throws(() => verifyDigest(Buffer.from("wrong"), sums), /checksum/);
  assert.throws(() => verifyDigest(data, sums + sums), /checksum/);
}));

it("updates only installed targets and restores a portable engine and copied skills offline", () => sandbox(async home => {
  const cwd = path.join(home, "my project");
  const root = path.join(home, "portable");
  fs.mkdirSync(path.join(cwd, ".codex"), { recursive: true });
  const hooks = path.join(cwd, ".codex", "hooks.json");
  fs.writeFileSync(hooks, JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: "my-other-hook" }] }] } }));
  const options = { cwd, scope: "project", target: "all" } as const;
  runInstall({ ...options, target: "codex", observe: true });
  runInstall({ ...options, target: "claude" });
  const doc = JSON.parse(fs.readFileSync(hooks, "utf8"));
  doc.hooks.Stop[1].hooks[0].timeout = 42;
  fs.writeFileSync(hooks, JSON.stringify(doc));
  const initial = fs.readFileSync(hooks, "utf8");
  const skill = path.join(cwd, ".agents", "skills", "redhand", "SKILL.md");
  const before = fs.readFileSync(skill, "utf8");
  release(root, "1.5.0");
  let downloads = 0;
  const source = {
    root, current: "1.5.0", latest: async () => "1.6.0",
    download: async (v: string, dir: string) => { downloads++; return release(path.join(dir, "redhand"), v); },
  };
  assert.equal((await update({ ...options, dryRun: true }, source)).status, "preview");
  assert.equal(downloads, 0);
  assert.equal((await update(options, source)).status, "updated");
  assert.match(fs.readFileSync(skill, "utf8"), /1\.6\.0/);
  assert.match(fs.readFileSync(path.join(root, "dist", "cli.js"), "utf8"), /1\.6\.0/);
  assert.match(fs.readFileSync(hooks, "utf8"), /my-other-hook/);
  assert.equal(JSON.parse(fs.readFileSync(hooks, "utf8")).hooks.Stop[1].hooks[0].timeout, 42);
  const state = doctor(options).diagnostics;
  assert.equal(state.find(d => d.target === "codex")?.mode, "observe");
  assert.equal(state.find(d => d.target === "claude")?.mode, "enforce");
  assert.equal(fs.existsSync(path.join(cwd, ".cursor")), false);
  const current = fs.readFileSync(hooks, "utf8");
  fs.appendFileSync(hooks, "\n");
  await assert.rejects(update({ ...options, rollback: true }, source), /Edited after/);
  assert.match(fs.readFileSync(skill, "utf8"), /1\.6\.0/);
  fs.writeFileSync(hooks, current);
  process.env.REDHAND_OFFLINE = "1";
  assert.equal((await update({ ...options, rollback: true }, source)).status, "rolled-back");
  assert.equal(fs.readFileSync(hooks, "utf8"), initial);
  assert.equal(fs.readFileSync(skill, "utf8"), before);
  assert.match(fs.readFileSync(path.join(root, "dist", "cli.js"), "utf8"), /1\.5\.0/);
  assert.equal(downloads, 1);
}));

it("rejects unverified, tampered and older releases before modifying a project", () => sandbox(async home => {
  const root = path.join(home, "portable");
  release(root, "1.5.0");
  const opts = { cwd: home, scope: "project", target: "codex" } as const;
  const source = {
    root, current: "1.5.0", latest: async () => "1.6.0",
    download: async () => { throw new Error("Invalid attestation"); },
  };
  await assert.rejects(update(opts, source), /attestation/);
  await assert.rejects(update(opts, { ...source, latest: async () => "1.0.0" }), /downgrade/);
  await assert.rejects(update(opts, { ...source, download: async (v, dir) => {
    const sha = release(path.join(dir, "redhand"), v);
    fs.writeFileSync(path.join(dir, "redhand", "dist", "cli.js"), "changed");
    return sha;
  } }), /Changed or incomplete/);
  assert.match(fs.readFileSync(path.join(root, "dist", "cli.js"), "utf8"), /1\.5\.0/);
}));

it("keeps package-managed sources intact and reuses the verified local engine", () => sandbox(async cwd => {
  const root = path.join(cwd, "node_modules", "redhand");
  fs.mkdirSync(root, { recursive: true });
  const opts = { cwd, scope: "project", target: "cursor" } as const;
  const source = {
    root, current: "1.5.0", latest: async () => "1.6.0",
    download: async (v: string, dir: string) => release(path.join(dir, "redhand"), v),
  };
  assert.equal((await update(opts, source)).status, "external");
  runInstall(opts);
  assert.equal((await update(opts, source)).status, "updated");
  assert.deepEqual(fs.readdirSync(root), []);
  assert.equal(doctor(opts).diagnostics[0]?.installed, "1.6.0");
  assert.equal((await update(opts, source)).status, "current");
  const mcp = JSON.parse(fs.readFileSync(path.join(cwd, ".cursor", "mcp.json"), "utf8"));
  assert.match(mcp.mcpServers.redhand.args[0], /v1\.6\.0/);
}));
