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
for (const file of [".claude-plugin/plugin.json", ".codex-plugin/plugin.json", "plugin.json"]) {
  if (manifest(file).version !== version) throw new Error(`Version mismatch in ${file}`);
}

const portable = [
  "dist", "package.json", "skills/redhand", "rules", "assets/logo.jpg",
  "plugin.json", ".claude-plugin", ".codex-plugin", ".agents/plugins/marketplace.json",
  "hooks/claude-hooks.json", "hooks/codex-hooks.json", "README.md", "LICENSE",
];
const sums = [];
fs.mkdirSync(output, { recursive: true });
function archive(name, prefix, tree, paths) {
  const file = path.join(output, name);
  const format = name.endsWith(".zip") ? "zip" : "tar.gz";
  git("archive", "--format=" + format, "--prefix=" + prefix, "--output=" + file, tree, "--", ...paths);
  const digest = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  sums.push(`${digest}  ${name}`);
}

archive("redhand-skill.zip", "redhand/", revision + ":skills/redhand", []);
archive("redhand-portable.zip", "redhand/", revision, portable);
archive(`redhand-${version}.tgz`, "package/", revision, ["package.json", ...files]);
fs.writeFileSync(path.join(output, "SHA256SUMS"), sums.join("\n") + "\n");
console.log(`Redhand v${version} at ${revision}`);
console.log(sums.join("\n"));
