import { api, type DownloadItem, type Tab } from "./compat";
import { defaults, normalizeRules, validUrl, type Rules } from "./rules";
import {
  BridgeError,
  describe,
  forget,
  handoff,
  handoffTorrent,
  handoffTorrentUrl,
  handoffVideo,
  intercept,
  nativeRequest,
  mediaSource,
  videoName,
} from "./capture";
import { ownPage } from "./messages";
import {
  group,
  variants,
  youtube,
  youtubeId,
  type Found,
  type Player,
} from "./videos";

// Sensitive state is bounded memory only. Worker suspension deliberately loses
// it; automatic capture then uses available cookies/headers or browser fallback.
const observed = new Map<string, { at: number; headers: [string, string][] }>();
const bypass = new Map<string, number>();
// Manifests each tab requested, with the frame that plays them.
const candidates = new Map<number, { url: string; frame: number }[]>();
// Videos found per tab, shown on the toolbar icon.
const counts = new Map<number, number>();
// Duplicate suppression: URLs being handed off now, and URLs Okytes accepted
// in the last few seconds through any path (context menu, popup, automatic).
const inflight = new Set<string>();
const accepted = new Map<string, number>();
// Chromium assigns filenames after onCreated; type rules wait for that event.
const awaitingName = new Map<number, DownloadItem>();
const menus = api.contextMenus ?? api.menus;

function remember(url: string): void {
  if (accepted.size >= 64) accepted.delete(accepted.keys().next().value ?? "");
  accepted.set(url, Date.now() + 10000);
}
// Diagnostics name the host only; full URLs can carry signed tokens.
function host(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "invalid URL";
  }
}
let badgeTimer: ReturnType<typeof setTimeout> | undefined;
function feedback(error: string | null, detail = ""): void {
  const message = error ? describe(error) : "Sent to Okytes";
  if (error) console.warn(`[okytes] ${error}${detail ? ` (${detail})` : ""}`);
  const action = api.action;
  if (!action) return;
  void api.tabs
    .query({ active: true, currentWindow: true })
    .catch(() => [] as Tab[])
    .then(async ([tab]) => {
      // A tab's own video count would cover a badge set for all tabs.
      const tabId = tab?.id;
      const scope = tabId === undefined ? {} : { tabId };
      clearTimeout(badgeTimer);
      badgeTimer = setTimeout(() => {
        void action.setTitle({ title: "Okytes", ...scope }).catch(() => {});
        if (tabId === undefined)
          void action.setBadgeText({ text: "" }).catch(() => {});
        else showCount(tabId);
      }, 8000);
      await action.setBadgeText({ text: error ? "!" : "✓", ...scope });
      await action.setBadgeBackgroundColor({
        color: error ? "#c62828" : "#2e7d32",
        ...scope,
      });
      await action.setTitle({ title: `Okytes — ${message}`, ...scope });
    })
    .catch(() => {});
}
function showCount(tabId: number): void {
  const count = counts.get(tabId) ?? 0;
  void Promise.all([
    api.action?.setBadgeText({ text: count ? String(count) : "", tabId }),
    api.action?.setBadgeBackgroundColor({ color: "#0062d1", tabId }),
  ]).catch(() => {});
}
async function rules(): Promise<Rules> {
  const stored = await api.storage.local.get("rules");
  try {
    return stored.rules ? normalizeRules(stored.rules) : defaults;
  } catch {
    return defaults;
  }
}
// Earlier releases persisted `enabled: false` as their initial value. Migrate
// that one-time default, while preserving any later user choice.
async function initializeDefaults(): Promise<void> {
  const stored = await api.storage.local.get("rules");
  const marker = await api.storage.local.get("autoCaptureDefaultsVersion");
  if (marker.autoCaptureDefaultsVersion === 1) return;
  const value = stored.rules ? normalizeRules(stored.rules) : defaults;
  await api.storage.local.set({
    rules: { ...value, enabled: true },
    autoCaptureDefaultsVersion: 1,
  });
}
function originPattern(url: string): string {
  return `${new URL(url).origin}/*`;
}
async function sessionHeaders(url: string): Promise<[string, string][]> {
  const origin = originPattern(url);
  const result: [string, string][] = [];
  if (!(await api.permissions.contains({ origins: [origin] }))) return result;
  const request = observed.get(url);
  if (request && Date.now() - request.at < 30000)
    result.push(...request.headers);
  if (await api.permissions.contains({ permissions: ["cookies"] })) {
    const cookies = await api.cookies.getAll({ url });
    const value = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    if (
      value &&
      value.length <= 16384 &&
      !result.some(([name]) => name === "cookie")
    )
      result.push(["cookie", value]);
  }
  return result;
}

// Video hosts often require the embedding site. Like the browser's own default,
// this names the origin only, never the page address.
function withReferer(
  headers: [string, string][],
  page: string,
): [string, string][] {
  return headers.some(([name]) => name === "referer") || !validUrl(page)
    ? headers
    : [...headers, ["referer", `${new URL(page).origin}/`]];
}

async function automatic(item: DownloadItem): Promise<void> {
  const url = item.finalUrl || item.url;
  if (item.byExtensionId || inflight.has(url)) return;
  if ((accepted.get(url) ?? 0) > Date.now()) {
    // Okytes already owns this URL from an explicit capture moments ago.
    await forget(api, item.id);
    return;
  }
  const value = await rules();
  if (!value.enabled) return;
  // `.torrent` is metainfo, not an ordinary payload. The desktop fetches it
  // with the current origin session and imports it into the native queue.
  if (/\.torrent(?:[?#]|$)/i.test(url)) {
    inflight.add(url);
    try {
      const response = await handoffTorrentUrl(api, url, await sessionHeaders(url));
      if (!response.ok || !response.job_id) {
        feedback(response.error ?? "capture_rejected", "torrent");
        return;
      }
      remember(url);
      feedback(null, "torrent");
      await forget(api, item.id);
    } catch (error) {
      feedback(error instanceof BridgeError ? error.code : "host_exited", "torrent");
    } finally {
      inflight.delete(url);
    }
    return;
  }
  if (!item.filename && value.types.length) {
    if (awaitingName.size >= 32)
      awaitingName.delete(awaitingName.keys().next().value ?? -1);
    awaitingName.set(item.id, item);
    setTimeout(() => awaitingName.delete(item.id), 15000);
    return;
  }
  inflight.add(url);
  try {
    const captured = await intercept(
      api,
      item,
      value,
      (bypass.get(url) ?? 0) > Date.now(),
      sessionHeaders,
      (error) => feedback(error, host(url)),
    );
    if (captured) remember(url);
  } finally {
    inflight.delete(url);
  }
}
function isMediaRequest(url: string): boolean {
  try {
    const value = new URL(url);
    // Resolver adapters, rather than ephemeral player requests, own page URL
    // resolution, track selection and expiry refresh. The browser only offers
    // an explicit HLS/DASH manifest to the built-in media transport.
    return /\.(m3u8|mpd)(?:$|\.)/i.test(value.pathname);
  } catch {
    return false;
  }
}
api.downloads.onCreated.addListener((item) => {
  void automatic(item).catch(() => feedback("host_exited"));
});
api.downloads.onChanged.addListener((delta) => {
  const item = awaitingName.get(delta.id);
  if (!item) return;
  if (delta.state?.current && delta.state.current !== "in_progress") {
    awaitingName.delete(delta.id);
    return;
  }
  const filename = delta.filename?.current;
  if (!filename) return;
  awaitingName.delete(delta.id);
  void automatic({ ...item, filename }).catch(() => feedback("host_exited"));
});

let observing = false;
async function observe(): Promise<void> {
  if (observing) return;
  try {
    const listener = (request: {
      url: string;
      tabId: number;
      requestHeaders?: { name: string; value?: string }[];
    }) => {
      if (!validUrl(request.url)) return;
      const headers: [string, string][] = (request.requestHeaders ?? [])
        .filter(
          (h) =>
            ["authorization", "referer", "user-agent", "accept"].includes(
              h.name.toLowerCase(),
            ) &&
            h.value &&
            h.value.length <= 16384 &&
            /^[\x20-\x7e]*$/.test(h.value),
        )
        .slice(0, 16)
        .map((h) => [h.name.toLowerCase(), h.value ?? ""]);
      if (observed.size >= 64)
        observed.delete(observed.keys().next().value ?? "");
      const record = { at: Date.now(), headers };
      observed.set(request.url, record);
      setTimeout(() => {
        if (observed.get(request.url) === record) observed.delete(request.url);
      }, 30000);
    };
    try {
      // Chromium hides Referer and Cookie unless extraHeaders is requested.
      api.webRequest.onBeforeSendHeaders.addListener(
        listener,
        { urls: ["http://*/*", "https://*/*"] },
        ["requestHeaders", "extraHeaders"],
      );
    } catch {
      // Firefox rejects the Chromium-only option and exposes these headers anyway.
      api.webRequest.onBeforeSendHeaders.addListener(
        listener,
        { urls: ["http://*/*", "https://*/*"] },
        ["requestHeaders"],
      );
    }
    api.webRequest.onBeforeRequest.addListener(
      (request) => {
        // A new document replaces the videos of the one before it.
        if (request.type === "main_frame") {
          candidates.delete(request.tabId);
          counts.delete(request.tabId);
        }
        if (
          request.tabId < 0 ||
          !validUrl(request.url) ||
          !isMediaRequest(request.url)
        )
          return;
        if (candidates.size >= 32 && !candidates.has(request.tabId))
          candidates.delete(candidates.keys().next().value ?? -1);
        const entries = candidates.get(request.tabId) ?? [];
        if (
          !entries.some((entry) => entry.url === request.url) &&
          entries.length < 32
        )
          entries.push({ url: request.url, frame: request.frameId });
        candidates.set(request.tabId, entries);
        void api.tabs
          .sendMessage(
            request.tabId,
            { kind: "media_changed" },
            { frameId: request.frameId },
          )
          .catch(() => {});
      },
      { urls: ["http://*/*", "https://*/*"] },
    );
    observing = true;
  } catch { /* Explicit link capture remains available if observation fails. */ }
}
void observe();
api.permissions.onAdded.addListener(() => {
  void observe();
});

async function collect(tab: Tab): Promise<string[]> {
  if (tab.id === undefined || tab.incognito)
    throw new Error("Choose a normal HTTP/HTTPS tab");
  const result = await api.scripting.executeScript({
    target: { tabId: tab.id },
    func: () =>
      Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"))
        .slice(0, 1000)
        .map((a) => a.href),
  });
  return [
    ...new Set(result.flatMap((value) => value.result).filter(validUrl)),
  ].slice(0, 100);
}
// Plain video files that play in the page. Players that assemble the video in
// script (blob: sources) have no address of their own to download.
async function playing(tabId: number, frame?: number): Promise<string[]> {
  const result = await api.scripting.executeScript({
    target:
      frame === undefined ? { tabId, allFrames: true } : { tabId, frameIds: [frame] },
    func: () =>
      Array.from(document.querySelectorAll("video"))
        // Skips thumbnails and hover previews.
        .filter((video) => video.clientWidth >= 240 && video.clientHeight >= 135)
        .slice(0, 16)
        .map((video) => video.currentSrc),
  });
  return [...new Set(result.flatMap((value) => value.result ?? []))].filter(
    validUrl,
  );
}
// Only the page's own script world can see the player's list of qualities.
async function player(tabId: number): Promise<Player | null> {
  const [result] = await api.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: (): Player | null => {
      interface Reply {
        videoDetails?: { videoId?: unknown; title?: unknown };
        streamingData?: {
          adaptiveFormats?: { height?: unknown; contentLength?: unknown; mimeType?: unknown }[];
        };
      }
      const wanted = /[?&]v=([\w-]{11})|\/(?:shorts|live|embed)\/([\w-]{11})/.exec(location.href);
      for (const id of ["movie_player", "shorts-player"]) {
        const element = document.getElementById(id) as
          | (HTMLElement & { getPlayerResponse?: () => Reply })
          | null;
        const reply = element?.getPlayerResponse?.();
        const video = String(reply?.videoDetails?.videoId ?? "");
        if (!reply || video !== (wanted?.[1] ?? wanted?.[2])) continue;
        return {
          id: video,
          title: String(reply.videoDetails?.title ?? ""),
          formats: (reply.streamingData?.adaptiveFormats ?? [])
            .slice(0, 200)
            .map((format) => ({
              height: Number(format.height ?? 0),
              size: Number(format.contentLength ?? 0),
              mime: String(format.mimeType ?? ""),
            })),
        };
      }
      return null;
    },
  });
  return result?.result ?? null;
}
const masters = new Map<string, NonNullable<ReturnType<typeof variants>> | null>();
async function inspectStream(url: string): Promise<void> {
  if (masters.has(url) || !/\.m3u8$/i.test(new URL(url).pathname)) return;
  if (masters.size >= 64) masters.delete(masters.keys().next().value ?? "");
  try {
    const response = await fetch(url, {
      credentials: "include",
      signal: AbortSignal.timeout(4000),
    });
    const text = response.ok ? await response.text() : "";
    masters.set(url, text.length < 1048576 ? variants(text, response.url) : null);
  } catch {
    // The stream is still offered, without separate qualities.
    masters.set(url, null);
  }
}
/** The videos of a tab, or of one of its frames. */
async function find(tab: Tab, frame?: number): Promise<Found[]> {
  if (tab.id === undefined || tab.incognito || !tab.url || !validUrl(tab.url))
    return [];
  const id = youtubeId(tab.url);
  if (id)
    return frame
      ? []
      : [youtube(id, tab.title ?? "", await player(tab.id).catch(() => null))];
  const streams = (candidates.get(tab.id) ?? [])
    .filter((entry) => frame === undefined || entry.frame === frame)
    .map((entry) => entry.url);
  await Promise.all(streams.slice(0, 8).map(inspectStream));
  const known = new Map(
    streams.flatMap((url) => {
      const list = masters.get(url);
      return list ? [[url, list] as const] : [];
    }),
  );
  const files = await playing(tab.id, frame).catch(() => []);
  return group(tab.title ?? "", files.filter((url) => !streams.includes(url)), streams, known);
}
async function captureFound(
  url: string,
  height: number | null,
  title: string,
  page: string,
): Promise<{ accepted: number; failed: number; errors: string[] }> {
  if (height === null) return captureUrls([url], true, { url: page, title });
  let code: string | null = null;
  try {
    const response = await handoffVideo(api, url, height, title);
    if (!response.ok) code = response.error ?? "capture_rejected";
  } catch (error) {
    code = error instanceof BridgeError ? error.code : "invalid_url";
  }
  feedback(code, "video");
  return {
    accepted: code ? 0 : 1,
    failed: code ? 1 : 0,
    errors: code ? [describe(code)] : [],
  };
}
async function captureUrls(
  urls: string[],
  media = false,
  page?: { url: string; title: string },
): Promise<{ accepted: number; failed: number; errors: string[] }> {
  if (!urls.length || urls.length > 100 || urls.some((url) => !validUrl(url)))
    throw new Error("Use 1–100 HTTP/HTTPS links");
  let ok = 0;
  const codes = new Set<string>();
  for (const url of urls) {
    try {
      const response = await handoff(api, {
        // Manifest URLs use the media pipeline; signed direct media endpoints
        // (including YouTube's videoplayback requests) are regular HTTP jobs.
        url:
          media && /\.(m3u8|mpd)(?:[?#]|$)/i.test(url)
            ? mediaSource(url)
            : url,
        filename: page ? videoName(url, page.title) : null,
        sha256: null,
        headers: page
          ? withReferer(await sessionHeaders(url), page.url)
          : await sessionHeaders(url),
      });
      if (response.ok) {
        ok++;
        remember(url);
      } else codes.add(response.error ?? "capture_rejected");
    } catch (error) {
      const code = error instanceof BridgeError ? error.code : "invalid_url";
      codes.add(code);
      // Without a host every remaining link fails the same way.
      if (code === "host_missing") break;
    }
  }
  const errors = [...codes];
  feedback(ok ? null : (errors[0] ?? "capture_rejected"), `${urls.length} link(s)`);
  return { accepted: ok, failed: urls.length - ok, errors: errors.map(describe) };
}
async function captureTorrent(magnet: string): Promise<boolean> {
  try {
    const response = await handoffTorrent(api, magnet);
    if (!response.ok || !response.job_id) {
      feedback(response.error ?? "capture_rejected", "torrent");
      return false;
    }
    feedback(null, "torrent");
    return true;
  } catch (error) {
    feedback(error instanceof BridgeError ? error.code : "host_exited", "torrent");
    return false;
  }
}
async function captureTorrentUrl(source: string): Promise<boolean> {
  try {
    const response = await handoffTorrentUrl(api, source, await sessionHeaders(source));
    if (!response.ok || !response.job_id) {
      feedback(response.error ?? "capture_rejected", "torrent");
      return false;
    }
    feedback(null, "torrent");
    return true;
  } catch (error) {
    feedback(error instanceof BridgeError ? error.code : "host_exited", "torrent");
    return false;
  }
}
async function message(
  value: unknown,
  tab?: Tab,
  frame = 0,
  page = "",
): Promise<unknown> {
  if (!value || typeof value !== "object") throw new Error("Invalid command");
  const input = value as Record<string, unknown>;
  if (
    input.kind === "bypass" &&
    tab?.id !== undefined &&
    typeof input.url === "string" &&
    validUrl(input.url)
  ) {
    if (bypass.size >= 64) bypass.delete(bypass.keys().next().value ?? "");
    bypass.set(input.url, Date.now() + 5000);
    return { ok: true };
  }
  const active = async () =>
    (await api.tabs.query({ active: true, currentWindow: true }))[0] ?? {};
  if (input.kind === "found") {
    const target = tab ?? (await active());
    const all = (await rules()).enabled ? await find(target) : [];
    if (target.id !== undefined) {
      if (counts.size >= 256) counts.delete(counts.keys().next().value ?? -1);
      counts.set(target.id, all.length);
      showCount(target.id);
    }
    return tab && all.length ? find(tab, frame) : all;
  }
  if (
    input.kind === "capture_found" &&
    !tab?.incognito &&
    typeof input.url === "string" &&
    typeof input.title === "string" &&
    (input.height === null || typeof input.height === "number")
  )
    return captureFound(
      input.url,
      input.height,
      input.title,
      tab ? page : ((await active()).url ?? ""),
    );
  // Content scripts may only mark a bypass for their own tab, list that tab's
  // videos, and send one after a click on the video button. Queue management
  // commands must originate from the extension's own pages, not a page script.
  if (tab) throw new Error("Command requires the extension popup");
  if (input.kind === "ping") {
    const response = await nativeRequest(api, {
      version: 1,
      id: crypto.randomUUID(),
      operation: { kind: "Ping" },
    });
    // Closed is a normal state: the next download starts the app.
    if (response.error === "app_unavailable")
      return { ...response, closed: true, error: null };
    return response.ok
      ? response
      : { ...response, error: describe(response.error) };
  }
  if (
    input.kind === "capture" &&
    Array.isArray(input.urls) &&
    input.urls.every((url) => typeof url === "string")
  )
    return captureUrls(input.urls, true);
  if (input.kind === "collect") return collect(await active());
  throw new Error("Unknown command");
}
api.runtime.onMessage.addListener((value, sender, reply) => {
  if (sender.id !== api.runtime.id) return false;
  const privileged = ownPage(sender, api.runtime.id, api.runtime.getURL(""));
  void message(
    value,
    privileged ? undefined : sender.tab,
    sender.frameId,
    sender.url,
  )
    .then(reply)
    .catch((error: unknown) =>
      reply({
        // Our own errors carry actionable text without URLs or credentials.
        error:
          error instanceof Error && error.message
            ? error.message
            : "Request failed. Check the app, site permission and link selection.",
      }),
    );
  return true;
});
async function register(): Promise<void> {
  await menus.removeAll();
  menus.create({
    id: "capture-link",
    title: "Download with Okytes",
    contexts: ["link"],
  });
  menus.create({
    id: "capture-media",
    title: "Download file with Okytes",
    contexts: ["video", "audio", "image"],
  });
  menus.create({
    id: "collect-links",
    title: "Collect links with Okytes",
    contexts: ["page"],
  });
}
// Registered on install and on every browser start: Firefox event pages do not
// reliably keep menus across restarts, and re-creating them is idempotent.
api.runtime.onInstalled.addListener(() => {
  void initializeDefaults().catch(() => {});
  void register();
});
api.runtime.onStartup.addListener(() => {
  void initializeDefaults().catch(() => {});
  void register();
});
void initializeDefaults().catch(() => {});
menus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "collect-links") {
    void collect(tab ?? {})
      .then((urls) => captureUrls(urls))
      .catch((error: unknown) =>
        feedback(error instanceof BridgeError ? error.code : "invalid_url"),
      );
    return;
  }
  const url = info.linkUrl || info.srcUrl;
  if (!url) {
    feedback("invalid_url");
    return;
  }
  if (url.toLowerCase().startsWith("magnet:")) {
    void captureTorrent(url);
    return;
  }
  if (!validUrl(url)) {
    feedback("invalid_url");
    return;
  }
  // Private windows stay in the browser, matching automatic capture.
  if (tab?.incognito) return;
  if (/\.torrent(?:[?#]|$)/i.test(url)) {
    void captureTorrentUrl(url).then((accepted) => {
      if (!accepted) return api.downloads.download({ url });
    });
    return;
  }
  void captureUrls([url]).then((result) => {
    // Explicit fallback: the user asked for this file, so the browser fetches
    // it and the toolbar badge explains why Okytes did not.
    if (!result.accepted) return api.downloads.download({ url });
  });
});
api.permissions.onRemoved.addListener(() => {
  observed.clear();
  candidates.clear();
  bypass.clear();
});
