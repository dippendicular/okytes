// Set one release version everywhere: node dev-tools/scripts/set-version.mjs 0.0.3
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
const next = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(next ?? ""))
  throw new Error("Usage: set-version.mjs MAJOR.MINOR.PATCH");
const config = "apps/desktop/src-tauri/tauri.conf.json";
const old = JSON.parse(readFileSync(config, "utf8")).version;
const change = (file, from, to) => {
  const text = readFileSync(file, "utf8");
  if (text.includes(from)) writeFileSync(file, text.replaceAll(from, to));
};
const files = execFileSync("git", ["ls-files", "*Cargo.toml"], {
  encoding: "utf8",
}).split("\n");
for (const file of files.filter(
  (file) => file && !file.includes("benchmarks/"),
))
  change(file, `version = "=${old}"`, `version = "=${next}"`);
change("Cargo.toml", `\nversion = "${old}"`, `\nversion = "${next}"`);
// A CRLF checkout keeps its \r before the \n, so the pattern above still matches.
for (const file of [config, "apps/desktop/package.json"])
  change(file, `"version": "${old}"`, `"version": "${next}"`);
for (const file of [
  "extensions/package.json",
  "extensions/chromium/manifest.json",
  "extensions/firefox/manifest.json",
]) {
  const text = readFileSync(file, "utf8");
  writeFileSync(file, text.replace(/"version": "[^"]+"/, `"version": "${next}"`));
}
// The lock file repeats each workspace crate's version.
const lock = readFileSync("Cargo.lock", "utf8");
writeFileSync(
  "Cargo.lock",
  lock.replace(
    /(name = "okytes[^"]*"\r?\nversion = ")([^"]+)"/g,
    (all, head, version) => (version === old ? `${head}${next}"` : all),
  ),
);
console.log(`${old} -> ${next}. Add a "## [${next}]" section to CHANGELOG.md.`);
