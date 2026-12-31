/** Write the signed latest.json that installed apps read, for a local Windows release. */
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";

const repository = "dippendicular/okytes"; // Same place as FEED in updates.rs.
const [, , directory, platform] = process.argv;
if (!directory || !["windows-x86_64", "windows-aarch64"].includes(platform))
  throw new Error("Usage: update-feed.mjs directory windows-x86_64|windows-aarch64");
if (!process.env.TAURI_SIGNING_PRIVATE_KEY)
  throw new Error("TAURI_SIGNING_PRIVATE_KEY is required");
const { version } = JSON.parse(
  await readFile("apps/desktop/src-tauri/tauri.conf.json", "utf8"),
);
const names = (await readdir(directory)).filter((name) =>
  name.includes(`_${version}_`),
);
const platforms = {};
for (const [kind, suffix] of [
  ["nsis", "-setup.exe"],
  ["msi", ".msi"],
]) {
  const name = names.find((name) => name.endsWith(suffix));
  if (!name || !names.includes(`${name}.sig`))
    throw new Error(`No signed ${kind} installer for ${version} in ${directory}`);
  platforms[`${platform}-${kind}`] = {
    url: `https://github.com/${repository}/releases/download/v${version}/${name}`,
    signature: (await readFile(join(directory, `${name}.sig`), "utf8")).trim(),
  };
}
const changelog = (await readFile("CHANGELOG.md", "utf8")).replaceAll("\r\n", "\n");
const notes =
  changelog.split(`## [${version}]`)[1]?.split("\n## [")[0].trim() ?? "";
const descriptor = Buffer.from(JSON.stringify({ version, notes, platforms }));
const path = join(directory, "update-descriptor.json");
await writeFile(path, descriptor);
execFileSync(
  process.execPath,
  [
    resolve("apps/desktop/node_modules/@tauri-apps/cli/tauri.js"),
    ...["signer", "sign", "--app-version", version, resolve(path)],
  ],
  { stdio: ["ignore", "ignore", "inherit"] },
);
await writeFile(
  join(directory, "latest.json"),
  JSON.stringify(
    {
      payload: descriptor.toString("base64"),
      signature: (await readFile(`${path}.sig`, "utf8")).trim(),
    },
    null,
    2,
  ) + "\n",
);
await rm(path);
await rm(`${path}.sig`);
console.log(`Update feed for ${version}: ${Object.keys(platforms).join(", ")}`);
