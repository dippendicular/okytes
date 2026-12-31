import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { listen } from "@tauri-apps/api/event";
import { useVirtualizer } from "@tanstack/react-virtual";
import { FileTransferForm, MediaForm } from "./Transfers";
import { VideoToolsNotice } from "./VideoTools";
import { TorrentForm, TorrentDiagnostics } from "./Torrents";
import { TrafficSettings, defaultTraffic } from "./TrafficSettings";
import { UpdateNotice, Updates } from "./Updates";
import { QuickAccess } from "./QuickAccess";
import { PeerShare } from "./PeerShare";
import { DownloadDetails } from "./Details";
import { ZipPreview } from "./ZipPreview";
import { Crawler } from "./Crawler";
import { CloudSettings, StorageSettings } from "./CloudSettings";
import { CaptureNotice } from "./CaptureNotice";
import {
  ContextMenu,
  fileActions,
  hasFile,
  type FileAction,
  type MenuItem,
} from "./FileActions";
import { FileIcon, Icon, type IconName } from "./icons";
import { AutomationSettings, StartAt, WhenDoneNotice } from "./Automation";
import {
  api,
  bytes,
  categories,
  category,
  duration,
  isYouTube,
  parseUrls,
  timeLeft,
  trackPace,
  withQuality,
  type Action,
  type Job,
  type Settings,
} from "./api";

const active = ["Probing", "Downloading", "Verifying", "Seeding"];
const views = [
  "All downloads",
  "Active",
  "Queued",
  "Completed",
  "Failed",
] as const;
const viewIcons: Record<(typeof views)[number], IconName> = {
  "All downloads": "all",
  Active: "active",
  Queued: "queued",
  Completed: "completed",
  Failed: "failed",
};
// Fixed by the virtualized list; the CSS row fills whichever applies.
const rowHeight = { comfortable: 62, compact: 48 };
type SortKey = "latest" | "name" | "progress";

function friendlyError(value: unknown): string {
  const raw = String(value).replace(/^Error:\s*/i, "");
  if (/duplicate URL/i.test(raw)) return "Duplicate download found.";
  if (/dns|name resolution|failed to lookup/i.test(raw)) return "The server name could not be found. Check the address and your connection.";
  if (/certificate|tls|ssl/i.test(raw)) return "The server's security certificate could not be verified.";
  if (/timed? out|timeout/i.test(raw)) return "The server did not respond in time. Okytes will retry when appropriate.";
  if (/connection refused/i.test(raw)) return "The server refused the connection. It may be offline or blocking downloads.";
  if (/error sending request|request failed|connection/i.test(raw)) return "Could not connect to the download server. Check the URL, internet connection, firewall, or server availability.";
  if (/403|forbidden/i.test(raw)) return "The server denied this download. The link may need permission or may have expired.";
  if (/404|not found/i.test(raw)) return "The file is no longer available at this address.";
  if (/disk|space|filesystem|permission/i.test(raw)) return `Storage problem: ${raw}`;
  return raw;
}

function elapsed(job: Job): string {
  return duration(
    Math.max(0, Date.parse(job.updated_at) - Date.parse(job.created_at)) / 1000,
  );
}

function host(url: string): string {
  try {
    return new URL(url.replace(/^(hls|dash)\+/, "")).host;
  } catch {
    return "";
  }
}

function shortcutFromEvent(event: KeyboardEvent | React.KeyboardEvent): string | null {
  if (!event.shiftKey || event.key === "Shift") return null;
  const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
  return `Shift+${key}`;
}

function Modal({
  title,
  children,
  open,
  onOpenChange,
  error,
  wide,
}: {
  title: string;
  children: React.ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  error?: string;
  wide?: boolean;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content className={wide ? "dialog wide" : "dialog"}>
          <div className="dialog-title">
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close aria-label="Close dialog" className="icon-button">
              <Icon name="close" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">
            {title} options
          </Dialog.Description>
          {error && (
            <p role="alert" className="alert">
              {error}
            </p>
          )}
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function App() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [connected, setConnected] = useState(false);
  const [historyOffset, setHistoryOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [view, setView] = useState<string>("All downloads");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("All types");
  const [error, setError] = useState("");
  const [menu, setMenu] = useState<{ job: Job; x: number; y: number }>();
  const [errorDetails, setErrorDetails] = useState<Job>();
  const [addOpen, setAddOpen] = useState(false);
  const [torrentOpen, setTorrentOpen] = useState(false);
  const [fileOpen, setFileOpen] = useState(false);
  const [mediaOpen, setMediaOpen] = useState(false);
  const [crawlOpen, setCrawlOpen] = useState(false);
  const [peerOpen, setPeerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [settings, setSettings] = useState<Settings>();
  const [urls, setUrls] = useState("");
  const [destination, setDestination] = useState("");
  const [duplicates, setDuplicates] = useState(false);
  const [quality, setQuality] = useState("1080p");
  const [organize, setOrganize] = useState(true);
  const [sort, setSort] = useState<SortKey>("latest");
  const [removeJob, setRemoveJob] = useState<Job>();
  const [removeFiles, setRemoveFiles] = useState(false);
  const [rememberRemove, setRememberRemove] = useState(false);
  const [duplicateUrls, setDuplicateUrls] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [rename, setRename] = useState("");
  const [samples, setSamples] = useState<number[]>([]);
  const [zipUrl, setZipUrl] = useState<string>();
  const [newLink, setNewLink] = useState("");
  const [upload, setUpload] = useState<{ name: string; provider: string; sent: number; total: number }>();
  useEffect(() => {
    let stop: (() => void) | undefined;
    let live = true;
    // Upload progress comes from the native completion handler.
    listen<{ name: string; provider: string; sent: number; total: number }>(
      "storage-progress",
      (event) => setUpload(event.payload.sent >= event.payload.total ? undefined : event.payload),
    )
      .then((unlisten) => {
        if (live) stop = unlisten;
        else unlisten();
      })
      .catch(() => {});
    return () => {
      live = false;
      stop?.();
    };
  }, []);
  const scroll = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const refreshLock = useRef(false);
  const seenStates = useRef(new Map<string, string>());
  const primed = useRef(false);
  const detailsOnStart = useRef(false);
  useEffect(() => {
    detailsOnStart.current = settings?.details_on_start ?? false;
  }, [settings]);

  const refresh = useCallback(async () => {
    if (refreshLock.current) return;
    refreshLock.current = true;
    try {
      const result: Job[] = [];
      let offset: number | null = historyOffset;
      // The UI retains at most 2048 rows; virtualized rendering stays independent of history size.
      while (offset !== null && result.length < 2048) {
        const page = await api.list(offset);
        result.push(...page.jobs);
        offset = page.next;
      }
      trackPace(result);
      setJobs(result);
      // Open a window once per transition into an active transfer. The first
      // refresh only records states, so launching the app opens nothing.
      const first = !primed.current;
      primed.current = true;
      for (const job of result) {
        const before = seenStates.current.get(job.id);
        if (
          !first &&
          detailsOnStart.current &&
          ["Probing", "Downloading"].includes(job.state) &&
          !["Probing", "Downloading", "Verifying"].includes(before ?? "")
        )
          void api.openDetails(job.id).catch(() => {});
        seenStates.current.set(job.id, job.state);
      }
      setConnected(true);
      setHasMore(offset !== null);
      const speed = result.reduce((sum, job) => sum + job.speed, 0);
      setSamples((old) => [...old.slice(-59), speed]);
    } catch (e) {
      setError(friendlyError(e));
      setConnected(false);
    } finally {
      refreshLock.current = false;
    }
  }, [historyOffset]);

  useEffect(() => {
    let live = true;
    void api
      .settings()
      .then((value) => {
        if (live) {
          setSettings(value);
          setDestination(value.destination);
        }
      })
      .catch((e) => setError(friendlyError(e)));
    void refresh();
    const interval = setInterval(() => {
      void refresh();
    }, 500);
    return () => {
      live = false;
      clearInterval(interval);
    };
  }, [refresh]);

  // Reload on open so limits set from detail windows are shown and preserved.
  useEffect(() => {
    if (!settingsOpen) return;
    let live = true;
    void api
      .settings()
      .then((value) => {
        if (live) setSettings(value);
      })
      .catch((e) => setError(friendlyError(e)));
    return () => {
      live = false;
    };
  }, [settingsOpen]);

  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      document.documentElement.dataset.theme =
        settings?.theme === "system" || !settings
          ? media.matches
            ? "dark"
            : "light"
          : settings.theme;
      document.documentElement.dataset.accent = settings?.accent ?? "blue";
      document.documentElement.dataset.density = settings?.density ?? "comfortable";
      document.documentElement.dataset.motion = settings?.animations === false ? "off" : "on";
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [settings]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (["INPUT", "TEXTAREA", "SELECT"].includes((event.target as HTMLElement)?.tagName)) return;
      const pressed = shortcutFromEvent(event);
      if (pressed === (settings?.shortcut_add ?? "Shift+N")) {
        event.preventDefault();
        setAddOpen(true);
      } else if (pressed === (settings?.shortcut_search ?? "Shift+F")) {
        event.preventDefault();
        searchInput.current?.focus();
      } else if (pressed === (settings?.shortcut_help ?? "Shift+?")) {
        event.preventDefault();
        setHelpOpen(true);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [settings]);

  const filtered = useMemo(
    () =>
      jobs.filter((job) => {
        if (view === "Active" && !active.includes(job.state)) return false;
        if (view === "Queued" && !["Queued", "Paused"].includes(job.state))
          return false;
        if (view === "Completed" && job.state !== "Completed") return false;
        if (view === "Failed" && !["Failed", "Cancelled"].includes(job.state))
          return false;
        return (
          (filter === "All types" || category(job.name) === filter) &&
          `${job.name} ${job.url} ${job.destination}`
            .toLowerCase()
            .includes(search.toLowerCase())
        );
      }).sort((a, b) => {
        if (sort === "name") return a.name.localeCompare(b.name);
        if (sort === "progress") return (b.total ? b.bytes / b.total : 0) - (a.total ? a.bytes / a.total : 0);
        return Date.parse(b.created_at) - Date.parse(a.created_at);
      }),
    [jobs, view, search, filter, sort],
  );
  const height =
    rowHeight[settings?.density === "compact" ? "compact" : "comfortable"];
  const virtual = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => height,
    overscan: 8,
  });
  useEffect(() => virtual.measure(), [virtual, height]);
  const selectedJob = jobs.find((job) => job.id === selected);

  function openFile(job: Job, how: FileAction) {
    setError("");
    api.openDownload(job.id, how).catch((e: unknown) => setError(String(e)));
  }
  function showDetails(job: Job) {
    // Own window like a classic download manager; the in-app dialog remains
    // for rename, priority and history actions.
    void api.openDetails(job.id).catch(() => {
      setSelected(job.id);
      setRename(job.name);
    });
  }
  function menuItems(job: Job): MenuItem[] {
    const items: MenuItem[] = hasFile(job)
      ? fileActions().map(({ key, label, icon }) => ({
          label,
          icon,
          run: () => openFile(job, key),
        }))
      : [];
    if (active.includes(job.state) || job.state === "Queued")
      items.push({
        label: job.state === "Seeding" ? "Stop sharing" : "Pause",
        icon: job.state === "Seeding" ? "stop" : "pause",
        run: () => void act(job, { kind: "Pause" }),
      });
    if (["Paused", "Failed"].includes(job.state))
      items.push({
        label: "Resume",
        icon: "play",
        run: () => void act(job, { kind: "Resume" }),
      });
    return [
      ...items,
      {
        label: "Copy link",
        icon: "copy",
        divided: items.length > 0,
        run: () =>
          void navigator.clipboard
            .writeText(job.url.replace(/^(hls|dash)\+/, ""))
            .catch(() => setError("The link could not be copied.")),
      },
      { label: "Details", icon: "details", run: () => showDetails(job) },
      {
        label: "Remove",
        icon: "remove",
        danger: true,
        divided: true,
        run: () => requestRemove(job),
      },
    ];
  }
  async function act(job: Job, action: Action) {
    setBusy(true);
    setError("");
    try {
      await api.control(job.id, action);
      await refresh();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }
  async function add() {
    setBusy(true);
    setError("");
    try {
      const parsed = parseUrls(urls).map((link) => withQuality(link, quality));
      await api.add({
        urls: parsed,
        destination: organize && destination === settings?.destination ? null : destination || null,
        allow_duplicates: duplicates,
      });
      setAddOpen(false);
      setUrls("");
      setDuplicates(false);
      await refresh();
    } catch (e) {
      if (/duplicate URL/i.test(String(e))) {
        setDuplicateUrls(
          parseUrls(urls).map((link) => withQuality(link, quality)),
        );
      } else {
        setError(friendlyError(e));
      }
    } finally {
      setBusy(false);
    }
  }
  async function resolveDuplicate(conflict: "rename" | "overwrite") {
    if (!duplicateUrls) return;
    setBusy(true);
    setError("");
    try {
      for (const url of duplicateUrls) {
        await api.submit({ url, destination: organize && destination === settings?.destination ? null : destination || null, filename: null, sha256: null, conflict, credentials: null });
      }
      setDuplicateUrls(undefined);
      setAddOpen(false);
      setUrls("");
      await refresh();
    } catch (e) { setError(friendlyError(e)); }
    finally { setBusy(false); }
  }
  async function clipboard() {
    try {
      const text = await api.clipboard();
      if (!text.trim()) throw new Error("Clipboard does not contain a URL");
      setUrls(text);
      setAddOpen(true);
    } catch (e) {
      setError(friendlyError(e));
    }
  }
  function requestRemove(job: Job) {
    const removeFile = settings?.remove_files ?? false;
    if (settings && !settings.confirm_remove) {
      void act(job, { kind: removeFile ? "RemoveFiles" : "Remove" });
      return;
    }
    setRemoveFiles(removeFile);
    setRememberRemove(false);
    setRemoveJob(job);
  }
  async function importFile(file?: File) {
    if (!file) return;
    if (file.size > 819200) {
      setError(
        "Import is too large. Use a text file containing at most 100 URLs.",
      );
      return;
    }
    try {
      const text = await file.text();
      parseUrls(text);
      setUrls(text);
      setAddOpen(true);
    } catch (e) {
      setError(friendlyError(e));
    }
  }
  const totalSpeed = jobs.reduce((sum, job) => sum + job.speed, 0);
  const peak = Math.max(1, ...samples);
  const trace = samples
    .map((value, i) => `${600 - ((samples.length - 1 - i) * 600) / 59},${58 - (value / peak) * 54}`)
    .join(" ");

  return (
    <div
      className="app"
      onDragOver={(e) => {
        e.preventDefault();
      }}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer.files.length) {
          void importFile(e.dataTransfer.files[0]);
        } else {
          setUrls(
            e.dataTransfer
              .getData("text/uri-list")
              .split("\n")
              .filter((line) => !line.startsWith("#"))
              .join("\n") || e.dataTransfer.getData("text/plain"),
          );
          setAddOpen(true);
        }
      }}
    >
      <aside className="sidebar">
        <img className="brand" src="/brand/okytes_icon_transperant.png" alt="Okytes" />
        <nav aria-label="Download views">
          {views.map((name) => (
            <button
              key={name}
              aria-current={view === name ? "page" : undefined}
              className={view === name ? "nav selected" : "nav"}
              aria-label={name}
              onClick={() => setView(name)}
            >
              <Icon name={viewIcons[name]} size={22} />
              <span>{name === "All downloads" ? "All" : name}</span>
              <span className="count">
                {
                  jobs.filter(
                    (job) =>
                      name === "All downloads" ||
                      (name === "Active"
                        ? active.includes(job.state)
                        : name === "Queued"
                          ? ["Queued", "Paused"].includes(job.state)
                          : name === "Failed"
                            ? ["Failed", "Cancelled"].includes(job.state)
                            : job.state === name),
                  ).length
                }
              </span>
            </button>
          ))}
        </nav>
        <div className="utilities">
          <button
            className="icon-button"
            aria-label="Keyboard shortcuts"
            title="Keyboard shortcuts"
            onClick={() => setHelpOpen(true)}
          >
            <Icon name="keyboard" />
          </button>
          <button
            className="icon-button"
            aria-label="Settings"
            title="Settings"
            onClick={() => setSettingsOpen(true)}
          >
            <Icon name="settings" />
          </button>
        </div>
      </aside>
      <main>
        <section className="sources" aria-label="Add downloads from">
          <button className="primary add" onClick={() => setAddOpen(true)}>
            <Icon name="add" size={20} />
            Add downloads
          </button>
          <button
            className="icon-button"
            aria-label="Paste from clipboard"
            title="Paste links from the clipboard"
            onClick={() => {
              void clipboard();
            }}
          >
            <Icon name="paste" />
          </button>
          <label className="icon-button file-button" title="Import links from a text file">
            <Icon name="import" />
            <input
              type="file"
              aria-label="Import URL file"
              accept=".txt,.urls,text/plain"
              onChange={(e) => {
                void importFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
          <span className="divider" />
          {(
            [
              ["torrent", "Torrent", "Add torrent", setTorrentOpen],
              ["media", "Media", "Add media", setMediaOpen],
              ["server", "FTP", "Add FTP / SFTP", setFileOpen],
              ["website", "Website", "Crawl website", setCrawlOpen],
              ["share", "LAN Share", "LAN Share", setPeerOpen],
            ] as const
          ).map(([icon, label, name, open]) => (
            <button
              key={icon}
              className="tool"
              aria-label={name}
              title={name}
              onClick={() => open(true)}
            >
              <Icon name={icon} size={20} />
              <span>{label}</span>
            </button>
          ))}
          <QuickAccess />
          <section className="speed" aria-label="Transfer speed">
            <svg
              viewBox="0 0 600 60"
              preserveAspectRatio="none"
              role="img"
              aria-label="Measured transfer rate over the last 30 seconds"
            >
              <polyline points={trace} />
            </svg>
            <strong>{bytes(totalSpeed)}/s</strong>
          </section>
        </section>
        {error && (
          <div role="alert" className="alert">
            {error}
            <button aria-label="Dismiss error" onClick={() => setError("")}>
              <Icon name="close" />
            </button>
          </div>
        )}
        <UpdateNotice />
        <WhenDoneNotice />
        <VideoToolsNotice jobs={jobs} />
        <CaptureNotice
          onOpen={(id) => {
            void api.openDetails(id).catch(() => setSelected(id));
          }}
        />
        <section className="toolbar" aria-label="Search and filters">
          <header>
            <h1>{view}</h1>
            <p className="muted">
              {filtered.length} total
              {jobs.some((j) => active.includes(j.state)) &&
                `, ${jobs.filter((j) => active.includes(j.state)).length} running`}
            </p>
          </header>
          <div className="search">
            <Icon name="search" />
            <input
              ref={searchInput}
              type="search"
              aria-label="Search downloads"
              placeholder="Search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <select
            aria-label="File category"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            {["All types", ...categories].map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
          <select aria-label="Sort downloads" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
            <option value="latest">Newest first</option>
            <option value="name">Name A–Z</option>
            <option value="progress">Progress</option>
          </select>
          <button
            disabled={
              busy ||
              !jobs.some(
                (j) => active.includes(j.state) || j.state === "Queued",
              )
            }
            onClick={() => {
              void (async () => {
                setBusy(true);
                try {
                  await api.pauseAll();
                  await refresh();
                } catch (e) {
                  setError(friendlyError(e));
                } finally {
                  setBusy(false);
                }
              })();
            }}
          >
            <Icon name="pause" />
            Pause all
          </button>
        </section>
        <div className="columns" aria-hidden="true">
          <span>Name</span>
          <span>Progress</span>
          <span>Speed</span>
          <span>Time left</span>
        </div>
        <div
          ref={scroll}
          className="job-list"
          role="list"
          aria-label="Downloads"
          tabIndex={0}
        >
          <div style={{ height: virtual.getTotalSize(), position: "relative" }}>
            {virtual.getVirtualItems().map((item) => {
              const job = filtered[item.index];
              return (
                <div
                  role="listitem"
                  aria-posinset={item.index + 1}
                  aria-setsize={filtered.length}
                  key={job.id}
                  className="job-row"
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setMenu({ job, x: e.clientX, y: e.clientY });
                  }}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: item.size,
                    transform: `translateY(${item.start}px)`,
                  }}
                >
                  <progress
                    className={job.state.toLowerCase()}
                    aria-label={`${job.name} progress`}
                    value={
                      job.total === null
                        ? undefined
                        : job.total === 0 && job.state === "Completed"
                          ? 1
                          : job.bytes
                    }
                    max={
                      job.total === null ? undefined : Math.max(1, job.total)
                    }
                    aria-valuetext={
                      job.total === null
                        ? `${bytes(job.bytes)} downloaded; total size unknown`
                        : undefined
                    }
                  />
                  <FileIcon name={job.name} type={category(job.name)} />
                  <div className="job-main">
                    <button
                      className="filename"
                      title={job.url}
                      onClick={() => {
                        setSelected(job.id);
                        setRename(job.name);
                      }}
                    >
                      {job.name}
                    </button>
                    <div className="job-meta">
                      <span className={`status ${job.state.toLowerCase()}`}>
                        {job.state}
                      </span>
                      {job.state === "Failed" && job.error ? (
                        <button
                          className="error-link"
                          aria-label={`Error details for ${job.name}`}
                          onClick={() => setErrorDetails(job)}
                        >
                          {friendlyError(job.error)}
                        </button>
                      ) : (
                        <span className="source">
                          {job.state === "Completed"
                            ? `in ${elapsed(job)}, from ${host(job.url)}`
                            : job.state === "Probing"
                              ? `connecting to ${host(job.url)}${job.retries ? `, retry ${job.retries}` : ""}`
                              : `from ${host(job.url)}`}
                          {job.priority !== 0 && `, priority ${job.priority}`}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="figure">
                    {job.total !== null &&
                    job.total > 0 &&
                    job.bytes < job.total ? (
                      <>
                        <strong>
                          {Math.floor((job.bytes / job.total) * 100)}%
                        </strong>
                        <small>of {bytes(job.total)}</small>
                      </>
                    ) : (
                      <span>
                        {job.total === null && !job.bytes
                          ? "Unknown"
                          : bytes(job.bytes)}
                      </span>
                    )}
                  </div>
                  <div className="figure">
                    {job.speed > 0 && `${bytes(job.speed)}/s`}
                  </div>
                  <div className="figure">
                    {timeLeft(job)}
                  </div>
                  <div className="row-controls">
                    {(active.includes(job.state) || job.state === "Queued") && (
                      <button
                        className="icon-button"
                        disabled={busy}
                        aria-label={`${job.state === "Seeding" ? "Stop sharing" : "Pause"} ${job.name}`}
                        title={job.state === "Seeding" ? "Stop sharing" : "Pause"}
                        onClick={() => {
                          void act(job, { kind: "Pause" });
                        }}
                      >
                        <Icon name={job.state === "Seeding" ? "stop" : "pause"} />
                      </button>
                    )}
                    {["Paused", "Failed"].includes(job.state) && (
                      <button
                        className="icon-button resume"
                        disabled={busy}
                        aria-label={`Resume ${job.name}`}
                        title="Resume"
                        onClick={() => {
                          void act(job, { kind: "Resume" });
                        }}
                      >
                        <Icon name="play" />
                      </button>
                    )}
                    {job.state === "Completed" && (
                      <button
                        className="icon-button"
                        aria-label={`Open the location of ${job.name}`}
                        title="Open file location"
                        onClick={() => openFile(job, "folder")}
                      >
                        <Icon name="folder" />
                      </button>
                    )}
                    <button
                      className="icon-button"
                      aria-label={`Details for ${job.name}`}
                      title="Details"
                      onClick={() => showDetails(job)}
                    >
                      <Icon name="details" />
                    </button>
                    <button
                      className="icon-button danger"
                      aria-label={`Remove ${job.name}`}
                      title="Remove"
                      onClick={() => requestRemove(job)}
                    >
                      <Icon name="remove" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          {!filtered.length && (
            <div className="empty" role="listitem">
              <Icon name="active" size={40} />
              <h2>
                {search || filter !== "All types"
                  ? "No matching downloads"
                  : "No downloads yet"}
              </h2>
              <p>
                Paste a link, or drop links or a text file onto this window.
              </p>
              <button onClick={() => setAddOpen(true)}>Add a download</button>
            </div>
          )}
        </div>
        <footer>
          <span className={connected ? "engine on" : "engine"}>
            {connected ? "Ready" : "Connecting to engine…"}
          </span>
          {upload && (
            <span>
              Uploading {upload.name} to{" "}
              {{ gdrive: "Google Drive", dropbox: "Dropbox", onedrive: "OneDrive" }[upload.provider] ??
                upload.provider}{" "}
              {upload.total ? Math.floor((upload.sent / upload.total) * 100) : 0}%
            </span>
          )}
          <span>Up to {settings?.concurrency ?? "—"} at once</span>
          {(historyOffset > 0 || hasMore) && (
            <div className="history-pages">
              <button
                className="icon-button"
                aria-label="Previous history page"
                disabled={!historyOffset || busy}
                onClick={() =>
                  setHistoryOffset(Math.max(0, historyOffset - 2048))
                }
              >
                <Icon name="back" />
              </button>
              <span>
                {historyOffset + 1}–{historyOffset + jobs.length}
              </span>
              <button
                className="icon-button"
                aria-label="Next history page"
                disabled={!hasMore || busy}
                onClick={() => setHistoryOffset(historyOffset + 2048)}
              >
                <Icon name="next" />
              </button>
            </div>
          )}
        </footer>
      </main>
      {menu && (
        <ContextMenu
          key={`${menu.job.id} ${menu.x} ${menu.y}`}
          x={menu.x}
          y={menu.y}
          label={`Actions for ${menu.job.name}`}
          items={menuItems(
            jobs.find((job) => job.id === menu.job.id) ?? menu.job,
          )}
          close={() => setMenu(undefined)}
        />
      )}
      <Modal
        title="Error details"
        open={!!errorDetails}
        onOpenChange={(open) => { if (!open) setErrorDetails(undefined); }}
      >
        <p className="error-details-text">{errorDetails?.name}</p>
        <p className="error-details-text">{friendlyError(errorDetails?.error ?? "")}</p>
        <details>
          <summary>Technical details</summary>
          <pre className="error-details-text">{errorDetails?.error}</pre>
        </details>
      </Modal>
      <Modal
        error={error}
        title="Add downloads"
        open={addOpen}
        onOpenChange={setAddOpen}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <label>
            URLs
            <textarea
              autoFocus
              placeholder="https://example.com/file.zip\nOne URL per line, up to 100"
              value={urls}
              onChange={(e) => setUrls(e.target.value)}
              required
            />
          </label>
          {urls.split(/\s+/).some(isYouTube) && (
            <label>
              YouTube quality
              <select
                value={quality}
                onChange={(e) => setQuality(e.target.value)}
              >
                <option value="2160p">4K (2160p)</option>
                <option value="1440p">1440p</option>
                <option value="1080p">1080p</option>
                <option value="720p">720p</option>
                <option value="480p">480p</option>
                <option value="360p">360p</option>
                <option value="audio">Audio only (M4A)</option>
              </select>
              <small className="muted">
                If a video does not have this quality, the next lower one is used.
              </small>
            </label>
          )}
          <label>
            Save to
            <input
              value={destination}
              onChange={(e) => setDestination(e.target.value)}
              required
            />
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={duplicates}
              onChange={(e) => setDuplicates(e.target.checked)}
            />
            Add duplicates without asking
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={organize} onChange={(e) => setOrganize(e.target.checked)} />
            Organize default downloads into Okytes folders by file type
          </label>
          <p className="muted">
            Existing files are preserved. Filename conflicts receive a numbered
            suffix. A pattern such as file[001-100].zip adds the whole series.
          </p>
          <button
            type="button"
            disabled={urls.trim().split(/\s+/).filter(Boolean).length !== 1}
            title="Lists the files inside a remote ZIP without downloading it"
            onClick={() => setZipUrl(urls.trim())}
          >
            Preview ZIP contents
          </button>
          <button
            type="button"
            disabled={busy || urls.trim().split(/\s+/).filter(Boolean).length !== 1}
            title="Replaces a single M3U, PLS or XSPF playlist link with the links it lists"
            onClick={() => {
              setError("");
              void api
                .expandPlaylist(urls.trim())
                .then((links) => setUrls(links.slice(0, 100).join("\n")))
                .catch((e) => setError(friendlyError(e)));
            }}
          >
            Expand playlist
          </button>
          <button className="primary" disabled={busy}>
            Start downloads
          </button>
        </form>
      </Modal>
      <Modal
        open={fileOpen}
        onOpenChange={setFileOpen}
        title="Add file transfer"
      >
        <FileTransferForm
          destination={destination}
          done={() => {
            setFileOpen(false);
            void refresh();
          }}
        />
      </Modal>
      <Modal
        open={mediaOpen}
        onOpenChange={setMediaOpen}
        title="Download media"
      >
        <MediaForm
          destination={destination}
          done={() => {
            setMediaOpen(false);
            void refresh();
          }}
        />
      </Modal>
      <Modal
        title="Add torrent"
        open={torrentOpen}
        onOpenChange={setTorrentOpen}
      >
        <TorrentForm
          destination={destination}
          done={() => {
            setTorrentOpen(false);
            void refresh();
          }}
        />
      </Modal>
      <Modal
        error={error}
        title="Download details"
        wide
        open={!!selectedJob}
        onOpenChange={(open) => {
          if (!open) setSelected(undefined);
        }}
      >
        {selectedJob && (
          <div className="details">
            <h3>{selectedJob.name}</h3>
            {["ftp", "ftps", "sftp"].includes(selectedJob.protocol) &&
              ["Failed", "Paused"].includes(selectedJob.state) && (
                <FileTransferForm
                  id={selectedJob.id}
                  protocol={selectedJob.protocol}
                  destination={destination}
                  done={() => {
                    setSelected(undefined);
                    void refresh();
                  }}
                />
              )}
            {selectedJob.protocol === "torrent" && (
              <TorrentDiagnostics id={selectedJob.id} />
            )}
            {selectedJob.error && (
              <p role="alert" className="alert">
                {friendlyError(selectedJob.error)}
              </p>
            )}
            <DownloadDetails
              key={selectedJob.id}
              job={selectedJob}
              busy={busy}
              act={act}
            />
            <dl>
              <dt>Added</dt>
              <dd>{new Date(selectedJob.created_at).toLocaleString()}</dd>
              {selectedJob.state === "Completed" && (
                <>
                  <dt>Completed</dt>
                  <dd>
                    {new Date(selectedJob.updated_at).toLocaleString()} ({elapsed(selectedJob)})
                  </dd>
                </>
              )}
            </dl>
            {["Queued", "Probing", "Downloading", "Paused", "Failed"].includes(
              selectedJob.state,
            ) && <StartAt key={selectedJob.id} job={selectedJob} />}
            {selectedJob.protocol !== "torrent" &&
              ["Paused", "Queued", "Failed"].includes(selectedJob.state) && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act(selectedJob, { kind: "Rename", value: rename });
                  }}
                >
                  <label>
                    Filename
                    <input
                      value={rename}
                      onChange={(e) => setRename(e.target.value)}
                      maxLength={200}
                    />
                  </label>
                  <button disabled={busy}>Rename</button>
                </form>
              )}
            {selectedJob.protocol === "http" &&
              ["Paused", "Failed"].includes(selectedJob.state) && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act(selectedJob, { kind: "Refresh", value: newLink }).then(
                      () => setNewLink(""),
                    );
                  }}
                >
                  <label>
                    Replace link
                    <input
                      type="url"
                      value={newLink}
                      placeholder="Paste a fresh link to the same file"
                      onChange={(e) => setNewLink(e.target.value)}
                      required
                    />
                  </label>
                  <p className="muted">
                    For expired or signed links. Progress is kept when the new
                    link serves the same file; then choose Resume.
                  </p>
                  <button disabled={busy}>Replace link</button>
                </form>
              )}
            {selectedJob.state === "Queued" && (
              <label>
                Queue priority
                <select
                  value={selectedJob.priority}
                  disabled={busy}
                  onChange={(e) => {
                    void act(selectedJob, {
                      kind: "Priority",
                      value: Number(e.target.value),
                    });
                  }}
                >
                  {[-100, -10, 0, 10, 100].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="actions">
              {selectedJob.protocol !== "torrent" && (
                <button
                  disabled={busy}
                  onClick={() => {
                    void act(selectedJob, { kind: "Restart" });
                  }}
                >
                  Download again
                </button>
              )}
              <button
                disabled={busy}
                onClick={() => {
                  requestRemove(selectedJob);
                }}
              >
                Remove from history
              </button>
            </div>
            <p className="muted">
              Removing history preserves completed files. Download again creates
              a new entry and preserves the existing file.
            </p>
          </div>
        )}
      </Modal>
      <Modal
        title="Crawl a website"
        wide
        open={crawlOpen}
        onOpenChange={setCrawlOpen}
      >
        <Crawler
          destination={destination}
          done={() => {
            setCrawlOpen(false);
            void refresh();
          }}
        />
      </Modal>
      <Modal
        title="ZIP contents"
        wide
        open={!!zipUrl}
        onOpenChange={(open) => {
          if (!open) setZipUrl(undefined);
        }}
      >
        {zipUrl && <ZipPreview key={zipUrl} url={zipUrl} />}
      </Modal>
      <Modal
        title="Duplicate download found"
        open={!!duplicateUrls}
        onOpenChange={(open) => { if (!open) setDuplicateUrls(undefined); }}
      >
        <div className="confirmation">
          <p>This address is already in your download history. What should Okytes do?</p>
          <div className="choice-grid">
            <button className="choice" disabled={busy} onClick={() => void resolveDuplicate("overwrite")}>
              <strong>Override</strong><span>Replace an existing file with the new download.</span>
            </button>
            <button className="choice" disabled={busy} onClick={() => void resolveDuplicate("rename")}>
              <strong>Rename</strong><span>Keep both files by adding a numbered suffix.</span>
            </button>
            <button className="choice" disabled={busy} onClick={() => setDuplicateUrls(undefined)}>
              <strong>Abort</strong><span>Keep the current download and add nothing.</span>
            </button>
          </div>
        </div>
      </Modal>
      <Modal
        title="Remove download?"
        open={!!removeJob}
        onOpenChange={(open) => { if (!open) setRemoveJob(undefined); }}
      >
        {removeJob && (
          <div className="confirmation">
            <p>Are you sure you want to remove <strong>{removeJob.name}</strong> from history?</p>
            <label className="checkbox delete-option">
              <input type="checkbox" checked={removeFiles} onChange={(e) => setRemoveFiles(e.target.checked)} />
              Also remove the downloaded file or folder from this computer
            </label>
            <label className="checkbox remember-option">
              <input type="checkbox" checked={rememberRemove} onChange={(e) => setRememberRemove(e.target.checked)} />
              Don’t ask again. Remember this choice for future removals.
            </label>
            <p className="muted">This cannot be undone. Removing history alone preserves completed files.</p>
            <div className="actions end">
              <button onClick={() => setRemoveJob(undefined)}>Keep download</button>
              <button
                className="danger-button"
                disabled={busy}
                onClick={() => {
                  const job = removeJob;
                  setRemoveJob(undefined);
                  setSelected(undefined);
                  if (rememberRemove && settings) {
                    // Start from stored settings: detail windows edit limits and
                    // completion actions independently of this window's copy.
                    void api
                      .settings()
                      .then((fresh) => {
                        const next = { ...fresh, confirm_remove: false, remove_files: removeFiles };
                        setSettings(next);
                        return api.setSettings(next);
                      })
                      .catch((e) => setError(friendlyError(e)));
                  }
                  void act(job, { kind: removeFiles ? "RemoveFiles" : "Remove" });
                }}
              >
                {removeFiles ? "Remove history and file" : "Remove from history"}
              </button>
            </div>
          </div>
        )}
      </Modal>
      <Modal
        error={error}
        title="Settings"
        open={settingsOpen}
        onOpenChange={(open) => {
          setSettingsOpen(open);
          if (!open)
            void api
              .settings()
              .then(setSettings)
              .catch((e) => setError(friendlyError(e)));
        }}
      >
        {settings && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setBusy(true);
              void api
                .settings()
                // Completion actions belong to detail windows; never overwrite them here.
                .then((fresh) => api.setSettings({ ...settings, completion: fresh.completion }))
                .then(() => {
                  setDestination(settings.destination);
                  setSettingsOpen(false);
                })
                .catch((e) => setError(friendlyError(e)))
                .finally(() => setBusy(false));
            }}
          >
            <label>
              Default download folder
              <input
                value={settings.destination}
                onChange={(e) =>
                  setSettings({ ...settings, destination: e.target.value })
                }
                required
              />
            </label>
            <label>
              Simultaneous downloads
              <input
                type="number"
                min={1}
                max={32}
                value={settings.concurrency}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    concurrency: Number(e.target.value),
                  })
                }
              />
            </label>
            <label>
              Appearance
              <select
                value={settings.theme}
                onChange={(e) =>
                  setSettings({ ...settings, theme: e.target.value })
                }
              >
                {["system", "light", "dark"].map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
            <div className="settings-grid">
              <label>
                Accent color
                <select value={settings.accent} onChange={(e) => setSettings({ ...settings, accent: e.target.value })}>
                  {["blue", "violet", "teal", "rose"].map((value) => <option key={value}>{value}</option>)}
                </select>
              </label>
              <label>
                Interface density
                <select value={settings.density} onChange={(e) => setSettings({ ...settings, density: e.target.value })}>
                  <option value="comfortable">Comfortable</option>
                  <option value="compact">Compact</option>
                </select>
              </label>
            </div>
            <label className="checkbox">
              <input type="checkbox" checked={settings.animations} onChange={(e) => setSettings({ ...settings, animations: e.target.checked })} />
              Interface animations
            </label>
            <fieldset className="settings-section">
              <legend>History removal</legend>
              <label className="checkbox">
                <input type="checkbox" checked={settings.confirm_remove} onChange={(e) => setSettings({ ...settings, confirm_remove: e.target.checked })} />
                Ask before removing a download
              </label>
              <label className="checkbox">
                <input type="checkbox" checked={settings.remove_files} onChange={(e) => setSettings({ ...settings, remove_files: e.target.checked })} />
                Remove downloaded files by default
              </label>
            </fieldset>
            <fieldset className="settings-section shortcut-settings">
              <legend>Keyboard shortcuts</legend>
              <p className="muted">Select a field and press Shift with another key.</p>
              {([[
                "shortcut_add", "Add downloads",
              ], ["shortcut_search", "Focus search"], ["shortcut_help", "Open shortcut guide"]] as const).map(([field, label]) => (
                <label key={field}>
                  {label}
                  <input readOnly value={settings[field]} onKeyDown={(event) => {
                    event.preventDefault();
                    const shortcut = shortcutFromEvent(event);
                    if (shortcut) setSettings({ ...settings, [field]: shortcut });
                  }} aria-label={`${label} shortcut`} />
                </label>
              ))}
            </fieldset>
            <TrafficSettings
              policy={settings.traffic ?? defaultTraffic}
              onChange={(traffic) => setSettings({ ...settings, traffic })}
            />
            <label className="checkbox">
              <input
                type="checkbox"
                checked={settings.notifications}
                onChange={(e) =>
                  setSettings({ ...settings, notifications: e.target.checked })
                }
              />
              Notify when a browser download is added, completed or failed
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={settings.details_on_start ?? false}
                onChange={(e) =>
                  setSettings({ ...settings, details_on_start: e.target.checked })
                }
              />
              Open a download window when a download starts
            </label>
            <AutomationSettings />
            <CloudSettings />
            <StorageSettings />
            <button className="primary" disabled={busy}>
              Save settings
            </button>
            <Updates />
          </form>
        )}
      </Modal>
      <Modal
        error={error}
        title="LAN Share"
        open={peerOpen}
        onOpenChange={setPeerOpen}
      >
        <PeerShare report={setError} />
      </Modal>
      <Modal
        error={error}
        title="Keyboard shortcuts"
        open={helpOpen}
        onOpenChange={setHelpOpen}
      >
        <dl>
          <dt>{settings?.shortcut_add ?? "Shift+N"}</dt>
          <dd>Add downloads</dd>
          <dt>{settings?.shortcut_search ?? "Shift+F"}</dt>
          <dd>Search</dd>
          <dt>{settings?.shortcut_help ?? "Shift+?"}</dt>
          <dd>Open this guide</dd>
          <dt>Escape</dt>
          <dd>Close dialog</dd>
          <dt>Tab / Shift + Tab</dt>
          <dd>Move between controls</dd>
        </dl>
        <button onClick={() => { setHelpOpen(false); setSettingsOpen(true); }}>
          Customize shortcuts
        </button>
      </Modal>
    </div>
  );
}
