import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, type Job } from "./api";
import { Icon, type IconName } from "./icons";

export type FileAction = "open" | "with" | "folder";
export const hasFile = (job: Job) =>
  job.state === "Completed" || job.state === "Seeding";
const openWith = navigator.userAgent.includes("Windows");

/** What can be done with a finished file, in the order it is offered. */
export function fileActions(): {
  key: FileAction;
  label: string;
  icon: IconName;
}[] {
  return [
    { key: "open", label: "Open", icon: "open" },
    ...(openWith
      ? [{ key: "with", label: "Open with…", icon: "apps" } as const]
      : []),
    { key: "folder", label: "Open file location", icon: "folder" },
  ];
}

export function FileButtons({ job }: { job: Job }) {
  const [error, setError] = useState("");
  if (!hasFile(job)) return null;
  return (
    <div className="file-actions">
      {fileActions().map(({ key, label, icon }) => (
        <button
          key={key}
          type="button"
          className={key === "open" ? "primary" : undefined}
          onClick={() => {
            setError("");
            api
              .openDownload(job.id, key)
              .catch((e: unknown) => setError(String(e)));
          }}
        >
          <Icon name={icon} />
          {label}
        </button>
      ))}
      {error && (
        <p role="alert" className="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export type MenuItem = {
  label: string;
  icon: IconName;
  run: () => void;
  danger?: boolean;
  /** Starts a new group. */
  divided?: boolean;
};

/** The menu a right click, or the keyboard's menu key, opens on a download. */
export function ContextMenu({
  x,
  y,
  label,
  items,
  close,
}: {
  x: number;
  y: number;
  label: string;
  items: MenuItem[];
  close: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const done = useRef(close);
  const [place, setPlace] = useState({ left: x, top: y });
  useEffect(() => {
    done.current = close;
  });
  useLayoutEffect(() => {
    const box = menu.current?.getBoundingClientRect();
    if (box)
      setPlace({
        left: Math.max(4, Math.min(x, innerWidth - box.width - 4)),
        top: Math.max(4, Math.min(y, innerHeight - box.height - 4)),
      });
  }, [x, y]);
  useEffect(() => {
    const before = document.activeElement;
    menu.current?.querySelector("button")?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (!menu.current?.contains(event.target as Node)) done.current();
    };
    const leave = () => done.current();
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("wheel", outside, { passive: true });
    window.addEventListener("blur", leave);
    window.addEventListener("resize", leave);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("wheel", outside);
      window.removeEventListener("blur", leave);
      window.removeEventListener("resize", leave);
      if (
        before instanceof HTMLElement &&
        (!document.activeElement || document.activeElement === document.body)
      )
        before.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div
      ref={menu}
      role="menu"
      aria-label={label}
      className="context-menu"
      style={place}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        const buttons = [
          ...(menu.current?.querySelectorAll("button") ?? []),
        ];
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = {
          ArrowDown: (at + 1) % buttons.length,
          ArrowUp: (at - 1 + buttons.length) % buttons.length,
          Home: 0,
          End: buttons.length - 1,
        }[event.key];
        if (next !== undefined) buttons[next]?.focus();
        else if (event.key === "Escape" || event.key === "Tab") close();
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          tabIndex={-1}
          className={`${item.danger ? "danger" : ""}${item.divided ? " divided" : ""}`}
          onClick={() => {
            close();
            item.run();
          }}
        >
          <Icon name={item.icon} />
          {item.label}
        </button>
      ))}
    </div>
  );
}
