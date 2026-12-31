import { useEffect, useRef, useState } from "react";
import { api, bytes, type Job } from "./api";
import type { VideoTools } from "../../../crates/core/bindings/VideoTools";

const waiting = (job: Job) =>
  job.protocol === "video" &&
  job.state === "Failed" &&
  !!job.error?.includes("Video tools are needed");

function list(names: string[]): string {
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * The Windows app ships its video tools. Where one is missing, this asks before
 * fetching it; once all are there, the waiting videos start by themselves.
 */
export function VideoToolsNotice({ jobs }: { jobs: Job[] }) {
  const blocked = jobs.filter(waiting).map((job) => job.id);
  const needed = blocked.length > 0;
  const current = useRef(blocked);
  const resumed = useRef(new Set<string>());
  const [tools, setTools] = useState<VideoTools>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  useEffect(() => {
    current.current = blocked;
  });
  useEffect(() => {
    if (!needed && !busy) return;
    let live = true;
    const read = () => {
      api
        .videoTools()
        .then((value) => live && setTools(value))
        .catch(() => {});
    };
    read();
    const timer = setInterval(read, busy ? 700 : 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [needed, busy]);
  const complete = needed && !busy && tools?.missing.length === 0;
  useEffect(() => {
    if (!complete) return;
    // Once per video, so one that fails again is left for the user.
    for (const id of current.current.filter((id) => !resumed.current.has(id))) {
      resumed.current.add(id);
      void api.control(id, { kind: "Resume" }).catch(() => {});
    }
  }, [complete]);
  if (!tools || (!needed && !busy)) return null;
  const ready = !tools.missing.length;
  const running = busy || tools.installing;
  async function resume() {
    for (const id of current.current)
      await api.control(id, { kind: "Resume" }).catch(() => {});
  }
  async function install() {
    setBusy(true);
    setFailure("");
    try {
      await api.installVideoTools();
      await resume();
    } catch (error) {
      setFailure(String(error));
    } finally {
      setBusy(false);
    }
  }
  const percent = tools.total
    ? Math.min(100, Math.floor((tools.received / tools.total) * 100))
    : 0;
  return (
    <div role="status" className="notice">
      <span>
        <strong>
          {ready ? "The video tools are ready." : `YouTube needs ${list(tools.missing)}.`}
        </strong>{" "}
        {failure ||
          (running
            ? `Downloading and checking, ${percent}%`
            : ready
              ? "The waiting videos can start."
              : tools.can_install
                ? `About ${bytes(tools.size)}, once, from their own publishers. Your video starts afterwards.`
                : "Install them with your package manager, then resume the video.")}
      </span>
      {(tools.can_install || ready) && (
        <button
          className="primary"
          disabled={running}
          onClick={() => {
            void (ready ? resume() : install());
          }}
        >
          {ready ? "Start videos" : failure ? "Try again" : "Download"}
        </button>
      )}
    </div>
  );
}
