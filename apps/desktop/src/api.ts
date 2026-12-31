import { invoke } from "@tauri-apps/api/core";
import type { Action } from "../../../crates/core/bindings/Action";
import type { AddInput } from "../../../crates/core/bindings/AddInput";
import type { Job } from "../../../crates/core/bindings/Job";
import type { Settings } from "../../../crates/core/bindings/Settings";
import type { Snapshot } from "../../../crates/core/bindings/Snapshot";
import type { Telemetry } from "../../../crates/core/bindings/Telemetry";
import type { Connection } from "../../../crates/core/bindings/Connection";
export type { Action, AddInput, Connection, Job, Settings, Snapshot, Telemetry };
export type PeerDevice = {
  peer_id: string | null;
  fullname: string;
  name: string;
  os: string;
  protocol: number;
  fingerprint: string;
  addresses: string[];
  port: number;
  trusted: boolean;
};
export type PeerRequest = {
  id: string;
  peer_fingerprint: string;
  direction: "inbound" | "outbound";
  manifest: {
    entries: Array<
      | { kind: "file"; path: string; size: number; sha256: string }
      | { kind: "directory"; path: string }
    >;
  };
  state: string;
  revision: number;
  bytes: number;
  total: number;
  files_completed: number;
  failure: string | null;
  destination: string | null;
};
export type PeerTrust = {
  id: string;
  fingerprint: string;
  revision: number;
  revoked: boolean;
};
export type CloudStatus = {
  url: string;
  device_id: string;
  name: string;
  error: string | null;
};
export type Automation = {
  when_done: string | null;
  pending: string | null;
  extract: boolean;
  starts: { id: string; at: number }[];
};
export type StorageProvider = {
  provider: string;
  name: string;
  configured: boolean;
  connected: boolean;
};
export const api = {
  inspectMedia: (url: string) =>
    invoke<import("../../../crates/core/bindings/MediaChoice").MediaChoice[]>(
      "inspect_media",
      { url },
    ),
  submit: (input: {
    url: string;
    destination: string | null;
    filename: string | null;
    sha256: string | null;
    conflict: string;
    credentials:
      | import("../../../crates/core/bindings/FileCredentials").FileCredentials
      | null;
  }) => invoke<string>("submit", { input }),
  authorizeFile: (
    id: string,
    credentials: import("../../../crates/core/bindings/FileCredentials").FileCredentials,
  ) => invoke<void>("authorize_file", { id, credentials }),
  inspectTorrent: (
    input: import("../../../crates/torrent-types/bindings/Input").Input,
  ) =>
    invoke<import("../../../crates/torrent-types/bindings/Metadata").Metadata>(
      "inspect_torrent",
      { input },
    ),
  addTorrent: (
    input: import("../../../crates/torrent-types/bindings/Input").Input,
  ) => invoke<string>("add_torrent", { input }),
  torrent: (id: string) =>
    invoke<import("../../../crates/torrent-types/bindings/Snapshot").Snapshot>(
      "torrent",
      { id },
    ),
  pauseAll: () => invoke<void>("pause_all"),
  list: (offset = 0) => invoke<Snapshot>("list", { offset }),
  get: (id: string) => invoke<Job>("get", { id }),
  telemetry: (id: string) => invoke<Telemetry>("telemetry", { id }),
  openDownload: (id: string, how: "open" | "with" | "folder") =>
    invoke<void>("open_download", { id, how }),
  openDetails: (id: string) => invoke<void>("open_details", { id }),
  videoTools: () =>
    invoke<import("../../../crates/core/bindings/VideoTools").VideoTools>(
      "video_tools",
    ),
  installVideoTools: () => invoke<void>("install_video_tools"),
  ffmpegStatus: () => invoke<string | null>("ffmpeg_status"),
  planMerge: (parts: string[]) => invoke<void>("plan_merge", { parts }),
  expandPlaylist: (url: string) => invoke<string[]>("expand_playlist", { url }),
  crawl: (
    input: import("../../../crates/core/bindings/CrawlInput").CrawlInput,
  ) =>
    invoke<import("../../../crates/core/bindings/CrawlResult").CrawlResult>(
      "crawl",
      { input },
    ),
  cloudStatus: () => invoke<CloudStatus | null>("cloud_status"),
  cloudPair: (url: string, code: string, name: string) =>
    invoke<CloudStatus>("cloud_pair", { url, code, name }),
  cloudUnpair: () => invoke<void>("cloud_unpair"),
  cloudHistory: () =>
    invoke<
      {
        job_id: string;
        name: string;
        source: string;
        state: string;
        total: number | null;
        bytes: number;
        updated_at: string;
        device_name: string | null;
      }[]
    >("cloud_history"),
  storageStatus: () => invoke<StorageProvider[]>("storage_status"),
  storageConfigure: (
    provider: string,
    clientId: string,
    clientSecret: string | null,
  ) =>
    invoke<void>("storage_configure", {
      provider,
      clientId,
      clientSecret,
    }),
  storageConnect: (provider: string) =>
    invoke<void>("storage_connect", { provider }),
  storageDisconnect: (provider: string) =>
    invoke<void>("storage_disconnect", { provider }),
  inspectZip: (url: string) =>
    invoke<import("../../../crates/core/bindings/ZipListing").ZipListing>(
      "inspect_zip",
      { url },
    ),
  add: (input: AddInput) => invoke<string[]>("add", { input }),
  control: (id: string, action: Action) =>
    invoke<void>("control", { id, action }),
  settings: () => invoke<Settings>("settings"),
  setSettings: (settings: Settings) =>
    invoke<void>("set_settings", { settings }),
  clipboard: () => invoke<string>("read_clipboard"),
  automation: () => invoke<Automation>("automation_state"),
  setWhenDone: (action: string | null) =>
    invoke<void>("set_when_done", { action }),
  setExtract: (enabled: boolean) => invoke<void>("set_extract", { enabled }),
  scheduleStart: (id: string, at: number | null) =>
    invoke<void>("schedule_start", { id, at }),
  peerIdentity: () =>
    invoke<{ fingerprint: string; certificate: string }>("peer_identity"),
  peerDiscover: () => invoke<PeerDevice[]>("peer_discover"),
  peerDiscoverySetting: () => invoke<{ enabled: boolean }>("peer_discovery_setting"),
  setPeerDiscovery: (enabled: boolean) =>
    invoke<{ enabled: boolean }>("set_peer_discovery", { enabled }),
  peerRequests: () => invoke<PeerRequest[]>("peer_requests"),
  peerTrust: (input: {
    id: string;
    certificate: string;
    confirmed_fingerprint: string;
    expected_revision: number | null;
  }) => invoke("peer_trust", { input }),
  peerTrusts: () => invoke<PeerTrust[]>("peer_trusts"),
  peerRevoke: (id: string, revision: number) =>
    invoke<PeerTrust>("peer_revoke", { id, revision }),
  openPeerDestination: (path: string) => invoke<void>("open_peer_destination", { path }),
  peerSend: (input: { peer_id: string; address: string; paths: string[] }) =>
    invoke<string>("peer_send", { input }),
  peerDecide: (
    id: string,
    expected_revision: number,
    action: "accept" | "reject" | "pause" | "retry" | "cancel",
    destination: string | null = null,
  ) =>
    invoke<PeerRequest>("peer_decide", {
      id,
      input: { expected_revision, action, destination },
    }),
};

/** File types, in the order the filter lists them. */
const types: [string, string][] = [
  ["Video", "mp4 mkv webm mov avi m4v wmv flv mpg mpeg 3gp m2ts"],
  ["Audio", "mp3 flac wav ogg m4a aac opus wma aiff mid"],
  ["Subtitle", "srt ass ssa vtt sub"],
  [
    "Image",
    "png jpg jpeg gif webp svg bmp tif tiff heic avif ico raw psd ai",
  ],
  ["Document", "pdf doc docx txt rtf odt md"],
  ["Spreadsheet", "xls xlsx xlsm ods csv tsv"],
  ["Presentation", "ppt pptx pps ppsx odp"],
  ["Book", "epub mobi azw3 fb2 djvu cbz cbr"],
  ["Archive", "zip rar 7z gz tar bz2 xz tgz zst cab"],
  [
    "Program",
    "exe msi msix msixbundle appx apk xapk jar dmg pkg deb rpm appimage flatpak snap run iso img vhd vhdx vmdk ova",
  ],
  ["Font", "ttf otf woff woff2 ttc"],
  [
    "Code",
    "js ts py rs c cpp h java go php html css json xml yaml yml toml sql sh ps1 ipynb",
  ],
  ["Torrent", "torrent"],
];
const typeOf = new Map(
  types.flatMap(([type, extensions]) =>
    extensions.split(" ").map((extension) => [extension, type]),
  ),
);
export const categories = [...types.map(([type]) => type), "Other"];
/** Keep in step with `organized_destination` in the desktop service. */
export function category(name: string): string {
  return (
    typeOf.get(/\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? "") ?? "Other"
  );
}
/** Without the `\\?\` form that canonical Windows paths have. */
export function displayPath(path: string): string {
  return path.replace(/^\\\\\?\\UNC\\/, "\\\\").replace(/^\\\\\?\\/, "");
}
const units: [string, number][] = [
  ["y", 31_536_000],
  ["mo", 2_592_000],
  ["d", 86_400],
  ["h", 3600],
  ["m", 60],
  ["s", 1],
];
/** "2h 13m 5s": the three largest units in use, with 30-day months. */
export function duration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  let rest = Math.ceil(seconds);
  const first = units.findIndex(([, size]) => rest >= size);
  if (first < 0) return "0s";
  const parts: string[] = [];
  for (const [name, size] of units.slice(first, first + 3)) {
    const count = Math.floor(rest / size);
    rest %= size;
    if (count) parts.push(`${count}${name}`);
  }
  return parts.join(" ");
}
// Time left follows a slower average than the shown speed: a short dip must not
// turn 40 seconds into 10 minutes.
const PACE_SECONDS = 10;
const paces = new Map<string, { speed: number; at: number }>();
/** Feed every fresh reading of a job; how often does not matter. */
export function trackPace(jobs: Job[], now = Date.now()): void {
  for (const job of jobs) {
    if (job.state !== "Downloading") {
      paces.delete(job.id);
      continue;
    }
    const last = paces.get(job.id);
    if (!last) {
      if (job.speed > 0) paces.set(job.id, { speed: job.speed, at: now });
      continue;
    }
    const weight = 1 - Math.exp(-(now - last.at) / 1000 / PACE_SECONDS);
    paces.set(job.id, {
      speed: last.speed + (job.speed - last.speed) * weight,
      at: now,
    });
  }
}
export function timeLeft(job: Job): string | null {
  const speed = paces.get(job.id)?.speed ?? 0;
  if (job.state !== "Downloading" || job.total === null || speed < 1)
    return null;
  return duration(Math.max(0, job.total - job.bytes) / speed);
}
export function bytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "—";
  const unit = Math.min(4, Math.floor(Math.log2(Math.max(1, value)) / 10));
  return `${(value / 1024 ** unit).toFixed(unit ? 1 : 0)} ${["B", "KiB", "MiB", "GiB", "TiB"][unit]}`;
}
/** Whether a link opens a single YouTube video, as the app recognizes it. */
export function isYouTube(link: string): boolean {
  return /^https?:\/\/(?:youtu\.be\/|(?:(?:www|m|music)\.)?youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|shorts\/|live\/|embed\/))[\w-]{11}(?![\w-])/i.test(
    link,
  );
}
/** Name the wanted quality of a YouTube link: "1080p", "720p", "audio"… */
export function withQuality(link: string, quality: string): string {
  return isYouTube(link) ? `${link.replace(/#.*$/, "")}#${quality}` : link;
}
// Values of one [from-to] or [from-to:step] range; null when the bracket is
// not a range (an IPv6 host, for example). Mirrors `okytes_core::batch`.
function batchRange(spec: string, limit: number): string[] | null {
  const match =
    /^(\d{1,15})-(\d{1,15})(?::(\d{1,6}))?$/.exec(spec) ??
    /^([a-z])-([a-z])(?::(\d{1,6}))?$/.exec(spec) ??
    /^([A-Z])-([A-Z])(?::(\d{1,6}))?$/.exec(spec);
  if (!match) return null;
  const step = match[3] === undefined ? 1 : Number(match[3]);
  const numeric = /\d/.test(match[1]);
  const first = numeric ? Number(match[1]) : match[1].charCodeAt(0);
  const last = numeric ? Number(match[2]) : match[2].charCodeAt(0);
  if (step < 1 || first > last) return null;
  // A leading zero asks for fixed-width numbers: [001-100].
  const width =
    numeric && match[1].length > 1 && match[1].startsWith("0")
      ? match[1].length
      : 0;
  const values: string[] = [];
  for (let n = first; n <= last && values.length <= limit; n += step)
    values.push(
      numeric ? String(n).padStart(width, "0") : String.fromCharCode(n),
    );
  return values;
}
/** Expand batch patterns such as `https://host/file[001-100].zip`. */
export function expandBatch(link: string, limit = 100): string[] {
  let links = [""];
  let rest = link;
  for (;;) {
    const open = rest.indexOf("[");
    const close = open < 0 ? -1 : rest.indexOf("]", open);
    if (close < 0) break;
    const values = batchRange(rest.slice(open + 1, close), limit);
    if (values) {
      if (links.length * values.length > limit)
        throw new Error(`Use at most ${limit} URLs per import.`);
      const before = rest.slice(0, open);
      links = links.flatMap((prefix) =>
        values.map((value) => prefix + before + value),
      );
      rest = rest.slice(close + 1);
    } else {
      const literal = rest.slice(0, open + 1);
      links = links.map((prefix) => prefix + literal);
      rest = rest.slice(open + 1);
    }
  }
  return links.map((prefix) => prefix + rest);
}
export function parseUrls(text: string): string[] {
  if (text.length > 819200)
    throw new Error("Import is too large. Use at most 100 URLs.");
  const urls = text
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((link) => expandBatch(link));
  if (urls.length > 100) throw new Error("Use at most 100 URLs per import.");
  return urls;
}
