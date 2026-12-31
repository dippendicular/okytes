import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Icon } from "./icons";

export function QuickAccess() {
  const [pairing, setPairing] = useState<{ code: string; url: string }>();
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  async function open() {
    setBusy(true);
    setFailure("");
    setCopied(false);
    setPairing(undefined);
    try {
      setPairing(await invoke("open_quick"));
    } catch (error) {
      setFailure(String(error).replace(/^Error:\s*/i, ""));
    } finally {
      setBusy(false);
    }
  }
  async function copy(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      setFailure(
        "The code could not be copied. Select it and copy it instead.",
      );
    }
  }
  useEffect(() => {
    let live = true;
    let remove: (() => void) | undefined;
    void listen("quick-open", () => {
      void open();
    })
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
    if (!pairing) return;
    const timer = setTimeout(() => setPairing(undefined), 120000);
    return () => clearTimeout(timer);
  }, [pairing]);
  return (
    <section className="quick-access" aria-label="Quick Download access">
      <button
        type="button"
        className="tool"
        aria-label="Quick Download"
        aria-busy={busy}
        title="Add and watch downloads from a browser tab"
        onClick={() => {
          if (!busy) void open();
        }}
      >
        <Icon name="quick" size={20} />
        <span>{busy ? "Opening…" : "Quick"}</span>
      </button>
      {(pairing || failure) && (
        <div role="status" className="popover">
          {pairing && (
            <>
              <strong>Pair the browser tab</strong>
              <p>
                Paste this code in the page that just opened. It works once, for
                two minutes.
              </p>
              <code>{pairing.code}</code>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  void copy(pairing.code);
                }}
              >
                <Icon name={copied ? "completed" : "copy"} />
                {copied ? "Copied" : "Copy code"}
              </button>
            </>
          )}
          {failure && <p>{failure}</p>}
          <button
            type="button"
            onClick={() => {
              setPairing(undefined);
              setFailure("");
            }}
          >
            Close
          </button>
        </div>
      )}
    </section>
  );
}
