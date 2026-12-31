import { validUrl } from "./rules";
/** One quality of a video; `height` marks a site video the app resolves. */
export interface Choice {
  label: string;
  detail: string;
  url: string;
  height: number | null;
}
export interface Found {
  title: string;
  choices: Choice[];
}
/** What a YouTube player reports about its video. Page data: never trusted. */
export interface Player {
  id: string;
  title: string;
  formats: { height: number; size: number; mime: string }[];
}

export function youtubeId(value: string): string | null {
  if (!validUrl(value)) return null;
  const url = new URL(value);
  if (!/^(www\.|m\.|music\.)?youtube\.com$/.test(url.hostname)) return null;
  const path = /^\/(?:shorts|live|embed)\/([^/]+)/.exec(url.pathname)?.[1];
  const id =
    url.pathname === "/watch" ? url.searchParams.get("v") : (path ?? null);
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}
export function size(bytes: number): string {
  if (!(bytes > 0)) return "";
  const unit = bytes >= 1024 ** 3 ? 3 : bytes >= 1024 ** 2 ? 2 : 1;
  return `${(bytes / 1024 ** unit).toFixed(unit === 3 ? 1 : 0)} ${["", "KB", "MB", "GB"][unit]}`;
}
/** Qualities of a YouTube video, with the size of video plus audio. */
export function youtube(id: string, title: string, player: Player | null): Found {
  const url = `https://www.youtube.com/watch?v=${id}`;
  const known = player?.id === id ? player : null;
  const formats = (known?.formats ?? []).filter(
    (f) => Number.isFinite(f.height) && Number.isFinite(f.size),
  );
  const largest = (list: Player["formats"]) =>
    Math.max(0, ...list.map((f) => f.size));
  // The app takes stereo AAC, not the larger surround track.
  const sound = formats.filter((f) => f.mime.startsWith("audio/mp4"));
  const stereo = sound.filter((f) => f.mime.includes("mp4a.40.2"));
  const audio = largest(stereo.length ? stereo : sound);
  const heights = [
    ...new Set(
      formats
        .filter((f) => f.mime.startsWith("video/") && f.height >= 100)
        .map((f) => f.height),
    ),
  ]
    .sort((a, b) => b - a)
    .slice(0, 10);
  const choices = (heights.length ? heights : [1080, 720, 480, 360]).map(
    (height) => {
      const same = formats.filter(
        (f) => f.height === height && f.mime.startsWith("video/"),
      );
      // The app prefers H.264 where the site offers it.
      const common = same.filter((f) => f.mime.includes("avc1"));
      const video = largest(common.length ? common : same);
      return {
        label: `${height}p`,
        detail: video ? size(video + audio) : "",
        url,
        height,
      };
    },
  );
  return {
    title: known?.title || title.replace(/^\(\d+\)\s*/, "").replace(/ - YouTube$/, ""),
    choices: [
      ...choices,
      { label: "Audio only", detail: size(audio), url, height: 0 },
    ],
  };
}
/** Playlists listed by an HLS master playlist; null when it is not one. */
export function variants(
  text: string,
  base: string,
): { url: string; height: number; complete: boolean }[] | null {
  if (!text.startsWith("#EXTM3U") || !text.includes("#EXT-X-STREAM-INF"))
    return null;
  const lines = text.split(/\r?\n/);
  const result: { url: string; height: number; complete: boolean }[] = [];
  lines.forEach((line, index) => {
    if (!line.startsWith("#EXT-X-STREAM-INF:")) return;
    const target = lines.slice(index + 1).find((next) => next && !next.startsWith("#"));
    if (!target) return;
    try {
      result.push({
        url: new URL(target, base).href,
        height: Number(/RESOLUTION=\d+x(\d+)/.exec(line)?.[1] ?? 0),
        // A separate audio group would leave this playlist silent.
        complete: !/[:,]AUDIO=/.test(line),
      });
    } catch {
      // An unusable entry is left out.
    }
  });
  return result;
}
/** Group the files and streams of a page. `masters` maps a master playlist to its variants. */
export function group(
  title: string,
  files: string[],
  streams: string[],
  masters: Map<string, NonNullable<ReturnType<typeof variants>>>,
): Found[] {
  const name = (url: string) => {
    const path = new URL(url).pathname;
    return decodeName(path.split("/").pop() || new URL(url).hostname);
  };
  const covered = new Set(
    [...masters.values()].flatMap((list) => list.map((entry) => entry.url)),
  );
  const page = title || "Video";
  const found: Found[] = files.map((url) => ({
    title: page,
    choices: [{ label: "Original file", detail: name(url), url, height: null }],
  }));
  for (const url of streams) {
    if (covered.has(url)) continue;
    const seen = new Set<number>();
    const listed = (masters.get(url) ?? [])
      .filter((entry) => entry.complete && entry.height > 0)
      .sort((a, b) => b.height - a.height)
      .filter((entry) => !seen.has(entry.height) && seen.add(entry.height));
    found.push({
      title: page,
      choices: [
        { label: "Best quality", detail: listed.length ? "" : name(url), url, height: null },
        ...listed.map((entry) => ({
          label: `${entry.height}p`,
          detail: "",
          url: entry.url,
          height: null,
        })),
      ],
    });
  }
  return found.slice(0, 32);
}
function decodeName(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
