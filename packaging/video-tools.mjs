/**
 * Put yt-dlp, Deno and FFmpeg beside the Windows app, so YouTube downloads work
 * without a further download. Each archive comes from its publisher and must
 * match the publisher's SHA-256. An unchanged program is not fetched again.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";

const [, , target, outputDirectory] = process.argv;
if (!target) throw new Error("Usage: video-tools.mjs target-triple");
const output = resolve(
  outputDirectory ?? "apps/desktop/src-tauri/video-tools",
);
// The app looks for bundled programs only where all three publishers offer them.
if (target !== "x86_64-pc-windows-msvc") {
  await rm(output, { recursive: true, force: true });
  console.log(`No bundled video tools for ${target}`);
  process.exit(0);
}

const ytDlp = "https://github.com/yt-dlp/yt-dlp/releases/latest/download";
const deno =
  "https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip";
const ffmpeg =
  "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";
// Keep in step with apps/desktop/service/src/tools.rs.
const tools = [
  {
    key: "yt_dlp",
    name: "yt-dlp",
    archive: `${ytDlp}/yt-dlp_win.zip`,
    checksums: `${ytDlp}/SHA2-256SUMS`,
    listed: "yt-dlp_win.zip",
    select: [],
    programs: ["yt-dlp.exe"],
    version: ["--version"],
    source: "https://github.com/yt-dlp/yt-dlp",
    license: "GPL-3.0-or-later as distributed; see _internal/THIRD_PARTY_LICENSES.txt",
  },
  {
    key: "deno",
    name: "deno",
    archive: deno,
    checksums: `${deno}.sha256sum`,
    select: [],
    programs: ["deno.exe"],
    version: ["--version"],
    source: "https://github.com/denoland/deno",
    license: "MIT; see LICENSE.md",
    licenseFile: [
      "https://raw.githubusercontent.com/denoland/deno/main/LICENSE.md",
      "LICENSE.md",
    ],
  },
  {
    key: "ffmpeg",
    name: "ffmpeg",
    archive: ffmpeg,
    // The publisher's own site is slow; its GitHub release is the same file.
    mirror: async () => {
      const page = await get("https://www.gyan.dev/ffmpeg/builds/release-version");
      const version = (await page.text()).trim();
      if (!/^[0-9.]+$/.test(version)) throw new Error("unexpected version");
      return `https://github.com/GyanD/codexffmpeg/releases/download/${version}/ffmpeg-${version}-essentials_build.zip`;
    },
    checksums: `${ffmpeg}.sha256`,
    select: [
      "--strip-components",
      "1",
      "*/bin/ffmpeg.exe",
      "*/bin/ffprobe.exe",
      "*/LICENSE",
      "*/README.txt",
    ],
    // Release archives keep the programs in bin; the app expects them on top.
    flatten: "bin",
    programs: ["ffmpeg.exe", "ffprobe.exe"],
    version: ["-version"],
    source: "https://github.com/FFmpeg/FFmpeg, build details in README.txt",
    license: "GPL-3.0; see LICENSE",
  },
];

async function get(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(600_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response;
}
async function publishedHash(tool) {
  const lines = (await (await get(tool.checksums)).text()).split(/\r?\n/);
  for (const line of lines) {
    const words = line.trim().split(/\s+/);
    if (tool.listed && !words.some((w) => w.replace(/^\*/, "") === tool.listed))
      continue;
    const hash = words.find((word) => /^[0-9a-f]{64}$/i.test(word));
    if (hash) return hash.toLowerCase();
  }
  throw new Error(`No published checksum for ${tool.name}`);
}

/** The archive, only when it matches the published hash. */
async function download(tool, hash) {
  const sources = [async () => tool.archive];
  if (tool.mirror) sources.unshift(tool.mirror);
  let failure;
  for (const source of sources) {
    try {
      const response = await get(await source());
      const bytes = Buffer.from(await response.arrayBuffer());
      if (createHash("sha256").update(bytes).digest("hex") === hash)
        return bytes;
      failure = new Error("it does not match its published checksum");
    } catch (error) {
      failure = error;
    }
  }
  throw new Error(`${tool.name} could not be downloaded: ${failure.message}`);
}

const list = join(output, "tools.json");
const known = existsSync(list) ? JSON.parse(await readFile(list, "utf8")) : {};
await mkdir(output, { recursive: true });
const installed = { ...known };
let saving = Promise.resolve();
const save = () =>
  writeFile(list, `${JSON.stringify(installed, null, 2)}\n`);
const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");

async function prepare(tool) {
  const home = join(output, tool.name);
  const complete =
    known[tool.key] && tool.programs.every((p) => existsSync(join(home, p)));
  let hash;
  try {
    hash = await publishedHash(tool);
  } catch (error) {
    if (!complete) throw error;
    console.warn(`${tool.name}: release not checked (${error.message})`);
    return;
  }
  if (complete && known[tool.key] === hash) {
    console.log(`${tool.name}: up to date`);
    return;
  }
  console.log(`${tool.name}: downloading`);
  // Outside the output folder, so an interrupted run is never bundled.
  const work = await mkdtemp(`${output}-`);
  try {
    const bytes = await download(tool, hash);
    const archive = join(work, "archive.zip");
    const files = join(work, "files");
    await writeFile(archive, bytes);
    await mkdir(files);
    execFileSync(tar, ["-xf", archive, "-C", files, ...tool.select]);
    if (tool.flatten) {
      for (const program of tool.programs)
        await rename(join(files, tool.flatten, program), join(files, program));
      await rm(join(files, tool.flatten), { recursive: true });
    }
    if (tool.licenseFile)
      await writeFile(
        join(files, tool.licenseFile[1]),
        await (await get(tool.licenseFile[0])).text(),
      );
    for (const program of tool.programs)
      if (!existsSync(join(files, program)))
        throw new Error(`${tool.name}: ${program} is missing from the archive`);
    await rm(home, { recursive: true, force: true });
    await rename(files, home);
    // Saved per program, so an interrupted build continues with the rest.
    installed[tool.key] = hash;
    saving = saving.then(save);
    await saving;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

const results = await Promise.allSettled(tools.map(prepare));
const failed = results.find((result) => result.status === "rejected");
if (failed) throw failed.reason;

const notice = tools.map((tool) => {
  const version = execFileSync(
    join(output, tool.name, tool.programs[0]),
    tool.version,
    { encoding: "utf8", windowsHide: true },
  ).split(/\r?\n/)[0];
  return `${tool.name}\n  Version: ${version}\n  Licence: ${tool.license}\n  Source:  ${tool.source}\n  Archive: ${tool.archive}\n  SHA-256: ${installed[tool.key]}\n`;
});
await writeFile(
  join(output, "NOTICE.txt"),
  `Okytes runs these separate programs for site videos. They are unmodified.\nThe GNU GPL version 3 is in ffmpeg/LICENSE.\n\n${notice.join("\n")}`,
);
console.log(notice.join("\n"));
