import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Icon } from "./icons";

type Captured = { id: string; name: string; continued: boolean };

/** Says that a browser download arrived, for a few seconds. */
export function CaptureNotice({ onOpen }: { onOpen: (id: string) => void }) {
  const [captured, setCaptured] = useState<Captured>();
  useEffect(() => {
    let live = true;
    let remove: (() => void) | undefined;
    void listen<Captured>("captured", ({ payload }) => setCaptured(payload))
      .then((unlisten) => {
        if (live) remove = unlisten;
        else unlisten();
      })
      .catch(() => {});
    return () => {
      live = false;
      remove?.();
    };
  }, []);
  useEffect(() => {
    if (!captured) return;
    const timer = setTimeout(() => setCaptured(undefined), 6000);
    return () => clearTimeout(timer);
  }, [captured]);
  return (
    <div className="toast-region" role="status">
      {captured && (
        <div className="toast">
          <div>
            <strong>
              {captured.continued ? "Download continued" : "Download added"}
            </strong>
            <span title={captured.name}>{captured.name}</span>
          </div>
          <button
            onClick={() => {
              onOpen(captured.id);
              setCaptured(undefined);
            }}
          >
            Details
          </button>
          <button
            className="icon-button"
            aria-label="Dismiss notice"
            onClick={() => setCaptured(undefined)}
          >
            <Icon name="close" />
          </button>
        </div>
      )}
    </div>
  );
}
