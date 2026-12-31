import { api } from "./compat";
import { checkedReply } from "./messages";
import { defaults, normalizeRules, type Rules } from "./rules";
import type { Choice, Found } from "./videos";
const status = document.getElementById("status") as HTMLParagraphElement;
const connection = document.getElementById("connection") as HTMLParagraphElement;
const urls = document.getElementById("urls") as HTMLTextAreaElement;
const auto = document.getElementById("auto") as HTMLInputElement;
const hint = document.getElementById("auto-hint") as HTMLParagraphElement;
async function send(value: unknown): Promise<unknown> {
  const result = await api.runtime.sendMessage(value);
  return checkedReply(result);
}
function reason(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
async function stored(): Promise<Rules> {
  const value = await api.storage.local.get("rules");
  return value.rules ? normalizeRules(value.rules) : defaults;
}
function describeAuto(rules: Rules): void {
  auto.checked = rules.enabled;
  const scoped =
    rules.allow.length || rules.types.length || rules.minBytes || rules.maxBytes;
  hint.textContent = rules.enabled
    ? scoped
      ? "Only downloads that match your rules."
      : ""
    : "Off. Right-click a link, or paste it below.";
}
void stored()
  .then(describeAuto)
  .catch(() => {
    hint.textContent = "Saved settings could not be read.";
  });
auto.addEventListener("change", () => {
  void stored()
    .then(async (rules) => {
      const next = normalizeRules({ ...rules, enabled: auto.checked });
      await api.storage.local.set({ rules: next });
      describeAuto(next);
    })
    .catch(() => {
      auto.checked = !auto.checked;
      hint.textContent = "The setting could not be saved.";
    });
});
const icon = (path: string) => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const shape = document.createElementNS("http://www.w3.org/2000/svg", "path");
  shape.setAttribute("d", path);
  svg.append(shape);
  return svg;
};
const text = (className: string, value: string) => {
  const span = document.createElement("span");
  span.className = className;
  span.textContent = value;
  return span;
};
function quality(found: Found, choice: Choice): HTMLButtonElement {
  const button = document.createElement("button");
  const detail = text("detail", choice.detail);
  detail.setAttribute("role", "status");
  button.append(text("quality", choice.label), detail, icon("M12 4v11M7 10.5l5 5 5-5M5 20h14"));
  button.addEventListener("click", () => {
    button.disabled = true;
    detail.textContent = "Sending…";
    void send({
      kind: "capture_found",
      url: choice.url,
      height: choice.height,
      title: found.title,
    })
      .then((value) => {
        const result = value as { accepted: number; errors: string[] };
        if (!result.accepted) throw new Error(result.errors[0]);
        detail.textContent = "Sent to Okytes";
      })
      .catch((error: unknown) => {
        button.disabled = false;
        detail.textContent = choice.detail;
        status.textContent = reason(error, "Okytes could not accept the video.");
      });
  });
  return button;
}
function showVideos(videos: Found[]): void {
  (document.getElementById("videos") as HTMLElement).hidden = !videos.length;
  document.getElementById("found")?.replaceChildren(
    ...videos.map((found) => {
      const item = document.createElement("details");
      item.open = videos.length === 1;
      const summary = document.createElement("summary");
      const title = text("title", found.title);
      title.title = found.title;
      summary.append(title, icon("M7 10l5 5 5-5"));
      item.append(summary, ...found.choices.map((choice) => quality(found, choice)));
      return item;
    }),
  );
}
void send({ kind: "found" })
  .then((value) => showVideos(value as Found[]))
  .catch(() => {
    // Browser pages and stores do not allow extensions to look inside.
  });
async function action(kind: string): Promise<void> {
  const button = document.getElementById(kind) as HTMLButtonElement;
  button.disabled = true;
  try {
    if (kind === "send") {
      const result = (await send({
        kind: "capture",
        urls: urls.value.split(/\s+/).filter(Boolean),
      })) as { accepted: number; failed: number; errors: string[] };
      status.textContent = result.failed
        ? `${result.accepted} sent to Okytes, ${result.failed} not accepted: ${result.errors.join(" ")} Your links remain here.`
        : `${result.accepted} sent to Okytes.`;
    } else if (kind === "collect") {
      const links = (await send({ kind })) as string[];
      urls.value = links.join("\n");
      status.textContent = `${links.length} links collected. Review before sending.`;
    } else await api.runtime.openOptionsPage();
  } catch (error) {
    status.textContent = `${reason(error, "Okytes is unavailable or site access was denied.")} Your links remain here.`;
  } finally {
    button.disabled = false;
  }
}
for (const id of ["send", "collect", "settings"])
  document.getElementById(id)?.addEventListener("click", () => {
    void action(id);
  });
void send({ kind: "ping" })
  .then((value) => {
    const response = value as {
      ok: boolean;
      closed?: boolean;
      error?: string | null;
    };
    connection.dataset.state = response.ok
      ? "on"
      : response.closed
        ? "closed"
        : "error";
    connection.textContent = response.ok
      ? "Connected"
      : response.closed
        ? "Closed, opens when needed"
        : "Not connected";
    if (response.error) status.textContent = response.error;
  })
  .catch((error: unknown) => {
    connection.dataset.state = "error";
    connection.textContent = "Not connected";
    status.textContent = reason(
      error,
      "Open the Okytes desktop app once to connect this browser.",
    );
  });
