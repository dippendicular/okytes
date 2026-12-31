import { api } from "./compat";
import type { Choice, Found } from "./videos";
// Tells the background when the page's videos change, so the toolbar icon can
// count them. With the optional setting it also puts a small download button on
// the main video, offering the same list as the popup. The closed shadow root and the trusted-click check
// keep page scripts from reading the list or starting a download.
const root = document.createElement("div");
const shadow = root.attachShadow({ mode: "closed" });
shadow.innerHTML = `<style>
:host { all: initial; position: fixed; z-index: 2147483647; display: none; }
.bar { display: flex; font: 600 13px/1 "Segoe UI", system-ui, sans-serif; border-radius: 6px; overflow: hidden; box-shadow: 0 2px 10px rgb(0 0 0 / 35%); }
button { font: inherit; color: #fff; background: #0a63d6; border: 0; margin: 0; padding: 0 12px; height: 34px; cursor: pointer; display: flex; align-items: center; gap: 8px; }
button:hover { background: #0852b3; }
button:focus-visible { outline: 2px solid #fff; outline-offset: -4px; }
button:disabled { cursor: default; background: #0852b3; }
#close { padding: 0 9px; border-left: 1px solid rgb(255 255 255 / 25%); }
svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
#list { font: 400 13px/1 "Segoe UI", system-ui, sans-serif; position: absolute; top: 38px; right: 0; width: 260px; max-height: 220px; overflow: auto; border-radius: 6px; box-shadow: 0 2px 10px rgb(0 0 0 / 35%); }
#list[hidden] { display: none; }
#list button { width: 100%; font-weight: 400; color: #1b1f24; background: #fff; border-bottom: 1px solid #e3e7ec; }
#list button:hover { background: #eaf2fd; }
#list span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; line-height: 1.4; }
</style>
<div class="bar">
<button id="get"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/></svg><span id="label" role="status"></span></button>
<button id="close" aria-label="Hide the Okytes button" title="Hide on this page"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
</div><div id="list" hidden></div>`;
const part = <T extends HTMLElement>(id: string) =>
  shadow.getElementById(id) as T;
const get = part<HTMLButtonElement>("get");
const label = part("label");
const list = part("list");
const idle = "Download video";
let video: HTMLVideoElement | null = null;
let choices: (Choice & { title: string })[] = [];
let hidden = false;
let busy = false;
let timer: ReturnType<typeof setTimeout> | undefined;

function largest(): HTMLVideoElement | null {
  let best: HTMLVideoElement | null = null;
  let area = 0;
  for (const item of Array.from(document.querySelectorAll("video"))) {
    const box = item.getBoundingClientRect();
    // Skips thumbnails, trackers and hover previews.
    if (box.width < 240 || box.height < 135) continue;
    if (box.width * box.height > area) {
      area = box.width * box.height;
      best = item;
    }
  }
  return best;
}
function place(): void {
  const box = video?.isConnected ? video.getBoundingClientRect() : null;
  const visible =
    !hidden &&
    box !== null &&
    box.width > 0 &&
    box.bottom > 50 &&
    box.top < innerHeight &&
    choices.length > 0;
  root.style.display = visible ? "block" : "none";
  if (!visible || !box) return;
  root.style.top = `${Math.max(box.top, 0) + 10}px`;
  root.style.right = `${Math.max(document.documentElement.clientWidth - box.right, 0) + 10}px`;
}
const resized = new ResizeObserver(place);
let follow: ReturnType<typeof setInterval> | undefined;
async function refresh(): Promise<void> {
  if (hidden) return;
  const next = largest();
  if (next !== video) {
    resized.disconnect();
    video = next;
    if (video) resized.observe(video);
  }
  if (video) {
    const stored = await api.storage.local.get(["rules", "videoButton"]);
    const rules = stored.rules as { enabled?: boolean } | undefined;
    if (rules?.enabled === false) {
      root.remove();
      return;
    }
    const reply = await api.runtime.sendMessage({ kind: "found" });
    if (stored.videoButton !== true) {
      root.remove();
      return;
    }
    choices = (Array.isArray(reply) ? (reply as Found[]) : []).flatMap((found) =>
      found.choices.map((choice) => ({ ...choice, title: found.title })),
    );
    if (!root.isConnected) document.documentElement.append(root);
    // Pages move their player without any event when content above it changes.
    follow ??= setInterval(place, 1000);
  }
  if (!busy) label.textContent = idle;
  place();
}
function schedule(): void {
  clearTimeout(timer);
  // Fails only after the extension was updated; the page then needs a reload.
  timer = setTimeout(() => void refresh().catch(() => root.remove()), 300);
}
async function download(choice: Choice & { title: string }): Promise<void> {
  busy = true;
  get.disabled = true;
  list.hidden = true;
  label.textContent = "Sending…";
  try {
    const reply = (await api.runtime.sendMessage({
      kind: "capture_found",
      url: choice.url,
      height: choice.height,
      title: choice.title,
    })) as { accepted?: number; errors?: string[]; error?: string };
    label.textContent = reply.accepted
      ? "Added to Okytes"
      : (reply.errors?.[0] ?? reply.error ?? "Not accepted");
  } catch {
    label.textContent = "Reload this page and try again";
  }
  setTimeout(() => {
    busy = false;
    get.disabled = false;
    label.textContent = idle;
  }, 5000);
}
get.addEventListener("click", (event) => {
  if (!event.isTrusted) return;
  if (choices.length === 1 && choices[0]) {
    void download(choices[0]);
    return;
  }
  list.replaceChildren(
    ...choices.map((choice) => {
      const item = document.createElement("button");
      const text = document.createElement("span");
      text.textContent = [choice.label, choice.detail].filter(Boolean).join("  ·  ");
      item.append(text);
      item.addEventListener("click", (chosen) => {
        if (chosen.isTrusted) void download(choice);
      });
      return item;
    }),
  );
  list.hidden = !list.hidden;
});
part("close").addEventListener("click", () => {
  hidden = true;
  place();
});
// Media events do not bubble, but they can be captured at the document.
for (const type of ["loadedmetadata", "play", "emptied"])
  document.addEventListener(type, schedule, true);
// YouTube changes videos without loading a new page.
document.addEventListener("yt-navigate-finish", schedule);
document.addEventListener("scroll", place, { capture: true, passive: true });
addEventListener("resize", place);
api.runtime.onMessage.addListener((value) => {
  if ((value as { kind?: string } | null)?.kind === "media_changed") schedule();
  return false;
});
if (document.querySelector("video")) schedule();
