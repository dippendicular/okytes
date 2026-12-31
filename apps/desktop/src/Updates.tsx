import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

type Offer = { version: string; notes: string };

const automaticKey = "okytes-automatic-updates";
function automatic(): boolean {
  try {
    return localStorage.getItem(automaticKey) !== "off";
  } catch {
    return true;
  }
}

/** Looks for a release shortly after launch, then daily, and offers it. */
export function UpdateNotice() {
  const [offer, setOffer] = useState<Offer>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  useEffect(() => {
    let live = true;
    const check = () => {
      if (!automatic()) return;
      // Offline, or a build without a release key: Settings gives the reason.
      invoke<Offer | null>("check_update")
        .then((update) => {
          if (live && update) setOffer(update);
        })
        .catch(() => {});
    };
    const first = setTimeout(check, 10_000);
    const daily = setInterval(check, 24 * 3600 * 1000);
    return () => {
      live = false;
      clearTimeout(first);
      clearInterval(daily);
    };
  }, []);
  if (!offer) return null;
  async function install() {
    setBusy(true);
    setFailure("");
    try {
      await invoke("download_update", { confirmed: true });
      // On Windows the installer closes Okytes and opens it again.
      await invoke("install_update", { confirmed: true });
      setOffer(undefined);
    } catch (error) {
      setFailure(String(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div role="status" className="notice">
      <span>
        <strong>Okytes {offer.version} is available.</strong>{" "}
        {failure ||
          (busy
            ? "Downloading and checking the update…"
            : "Okytes restarts to update. Running downloads continue, except those that need a browser login.")}
      </span>
      <button
        className="primary"
        disabled={busy}
        onClick={() => {
          void install();
        }}
      >
        {failure ? "Try again" : "Update now"}
      </button>
      <button disabled={busy} onClick={() => setOffer(undefined)}>
        Later
      </button>
    </div>
  );
}

export function Updates() {
  const [offer, setOffer] = useState<Offer>();
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [auto, setAuto] = useState(automatic);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try {
      await action();
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset>
      <legend>Software updates</legend>
      <p>
        Checking connects to GitHub; no account, device ID, download history or
        analytics are sent. Nothing is installed until you choose it.
      </p>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={auto}
          onChange={(event) => {
            setAuto(event.target.checked);
            try {
              localStorage.setItem(
                automaticKey,
                event.target.checked ? "on" : "off",
              );
            } catch {
              setMessage("This choice could not be saved.");
            }
          }}
        />
        Check for updates automatically, once a day
      </label>
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            setOffer(undefined);
            setVerified(false);
            const update = await invoke<Offer | null>("check_update");
            if (update) setOffer(update);
            else setMessage("You have the latest release.");
          })
        }
      >
        Check for updates
      </button>
      {offer && (
        <>
          <h3>Okytes {offer.version}</h3>
          <pre className="release-notes">{offer.notes}</pre>
          {!verified ? (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await invoke("download_update", { confirmed: true });
                  setVerified(true);
                  setMessage(
                    "Signature verified. Install when you are ready to close Okytes.",
                  );
                })
              }
            >
              Download and verify update
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await invoke("install_update", { confirmed: true });
                  setOffer(undefined);
                  setVerified(false);
                  setMessage(
                    "Installer started. Close and reopen Okytes when installation finishes.",
                  );
                })
              }
            >
              Install verified update
            </button>
          )}
        </>
      )}
      <p role="status">{busy ? "Working…" : message}</p>
    </fieldset>
  );
}
