// One version for the CLI, package lock and all native plugin manifests.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const version = process.argv[2]?.replace(/^v/, "");
if (!version || !/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(version)) {
  throw new Error("Usage: node scripts/prepare-release.mjs 1.5.0");
}
const files = ["package.json", "package-lock.json", "plugin.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json"];
const edits = files.map(name => {
  const file = path.join(root, name);
  const raw = fs.readFileSync(file, "utf8");
  const value = JSON.parse(raw);
  if (value.name !== "redhand") throw new Error(`Unexpected package in ${name}`);
  value.version = version;
  if (name === "package-lock.json") value.packages[""].version = version;
  return { file, next: JSON.stringify(value, null, 2) + "\n" };
});
const docs = path.join(root, "README.md");
const guide = fs.readFileSync(docs, "utf8").replace(
  /(crocs\/redhand@|crocs\/redhand\/tree\/|git clone --depth 1 --branch )v\d+\.\d+\.\d+(?=\/skills\/redhand|\s+https:\/\/github.com\/crocs\/redhand.git|\s*$)/gm,
  (_, prefix) => `${prefix}v${version}`,
);
edits.push({ file: docs, next: guide });
for (const { file, next } of edits) fs.writeFileSync(file, next);
console.log(`Prepared v${version}. Commit the versioned files and compiled output before tagging.`);
