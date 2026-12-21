// Export only committed files. No package manager or registry is needed.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const destination = process.argv[2];
if (!destination) throw new Error("Usage: node scripts/package-github.mjs <output-directory>");
const output = path.resolve(destination);
// Archiving the skill subtree skips the repository's root .gitattributes.
// Keep its bytes identical to the full bundle even on Windows.
const git = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "core.eol=lf", ...args],
  { cwd: root, encoding: "utf8" });
const revision = git("rev-parse", "HEAD").trim();
const manifest = file => JSON.parse(git("show", revision + ":" + file));
const { version, files } = manifest("package.json");
const lock = manifest("package-lock.json");
if (lock.version !== version || lock.packages[""].version !== version) throw new Error("Package lock version mismatch");
if (process.env.GITHUB_REF_TYPE === "tag" && process.env.GITHUB_REF_NAME !== `v${version}`) {
  throw new Error("The tag must match the package and plugin versions.");
}
for (const file of [".claude-plugin/plugin.json", ".codex-plugin/plugin.json", "plugin.json"]) {
  if (manifest(file).version !== version) throw new Error(`Version mismatch in ${file}`);
}

const portable = [
  "dist", "package.json", "skills/redhand", "rules", "assets/logo.jpg",
  "plugin.json", ".claude-plugin", ".codex-plugin", ".agents/plugins/marketplace.json",
  "hooks", "hooks.json", "README.md", "LICENSE",
];
// Include a manifest only in the ZIP. It distinguishes standalone installs
// from checkouts and lets the updater detect local edits before overwriting.
const entries = git("ls-tree", "-rz", revision, "--", ...portable).split("\0").filter(Boolean);
const hashes = {};
for (const entry of entries) {
  const [header, name] = entry.split("\t");
  if (!/^100(?:644|755) blob /.test(header)) throw new Error(`Unsupported file: ${name}`);
  const bytes = execFileSync("git", ["cat-file", "blob", header.split(" ")[2]], { cwd: root, maxBuffer: 8 * 1024 * 1024 });
  hashes[name] = createHash("sha256").update(bytes).digest("hex");
}
const index = JSON.stringify({ version, revision, files: hashes });
const sums = [];
fs.mkdirSync(output, { recursive: true });
function archive(name, prefix, tree, paths, flags = []) {
  const file = path.join(output, name);
  const format = name.endsWith(".zip") ? "zip" : "tar.gz";
  git("archive", ...flags, "--format=" + format, "--prefix=" + prefix, "--output=" + file, tree, "--", ...paths);
  const digest = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  sums.push(`${digest}  ${name}`);
}

archive("redhand-skill.zip", "redhand/", revision + ":skills/redhand", []);
archive("redhand-portable.zip", "redhand/", revision, portable, ["--add-virtual-file=redhand/portable.json:" + index]);
archive(`redhand-${version}.tgz`, "package/", revision, ["package.json", ...files]);
fs.writeFileSync(path.join(output, "SHA256SUMS"), sums.join("\n") + "\n");
console.log(`Redhand v${version} at ${revision}`);
console.log(sums.join("\n"));
