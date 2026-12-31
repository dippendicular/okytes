// One 24px line set, drawn here so the app ships no icon dependency.
const paths = {
  add: "M12 5v14M5 12h14",
  all: "M4 6h16M4 12h16M4 18h10",
  active: "M12 4v11M7 10.5l5 5 5-5M5 20h14",
  queued: "M12 7v5l3.5 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z",
  completed: "M8.5 12.2l2.5 2.5 4.7-5M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z",
  failed: "M12 8v4.5M12 16h.01M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z",
  torrent:
    "M6 4v8a6 6 0 0 0 12 0V4M6 8h4M14 8h4M10 4v8a2 2 0 0 0 4 0V4M6 4h4M14 4h4",
  media:
    "M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM10 9l5 3-5 3Z",
  server:
    "M5 4h14a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM5 13h14a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1ZM8 7.5h.01M8 16.5h.01",
  website:
    "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z",
  share:
    "M5 5h9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM7 17h5M9.5 13v4M17.5 10H20a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-3",
  quick: "M13 3 5 13.5h6L10.5 21 19 10h-6.2L13 3Z",
  paste:
    "M9 4h6v3H9ZM15 5h2a1.5 1.5 0 0 1 1.5 1.5v12A1.5 1.5 0 0 1 17 20H7a1.5 1.5 0 0 1-1.5-1.5v-12A1.5 1.5 0 0 1 7 5h2M9 12h6M9 15.5h4",
  import:
    "M13 3H7a1.5 1.5 0 0 0-1.5 1.5v15A1.5 1.5 0 0 0 7 21h10a1.5 1.5 0 0 0 1.5-1.5v-11ZM13 3v5.5h5.5M12 12v5M9.7 14.8l2.3 2.3 2.3-2.3",
  settings:
    "M4 7h9M17 7h3M4 17h3M11 17h9M15 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM9 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z",
  keyboard:
    "M4.5 6h15A1.5 1.5 0 0 1 21 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 16.5v-9A1.5 1.5 0 0 1 4.5 6ZM7 10h.01M10.3 10h.01M13.7 10h.01M17 10h.01M8 14h8",
  search: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM15.3 15.3 20 20",
  pause: "M9 5v14M15 5v14",
  play: "M8 5.2v13.6L18.5 12Z",
  stop: "M7 7h10v10H7Z",
  details: "M12 11v5M12 8h.01M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z",
  remove:
    "M5 7h14M10 7V4.5h4V7M7 7l.8 12.5h8.4L17 7M10.3 10.5v5.5M13.7 10.5v5.5",
  close: "M6.5 6.5l11 11M17.5 6.5l-11 11",
  copy: "M9 8.5h9.5V20H9ZM6 15.5H5V4h9.5v1.5",
  open: "M10 5H6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4M14 4h6v6M20 4l-9 9",
  folder:
    "M3.5 7A1.5 1.5 0 0 1 5 5.5h4.5l2 2.5H19a1.5 1.5 0 0 1 1.5 1.5V17a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 17Z",
  apps: "M5 5h5v5H5ZM14 5h5v5h-5ZM5 14h5v5H5ZM16.5 14v5M14 16.5h5",
  back: "M14.5 6l-6 6 6 6",
  next: "M9.5 6l6 6-6 6",
} as const;
export type IconName = keyof typeof paths;

/** Decorative by design: the control around it carries the accessible name. */
export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}

/** A sheet with a folded corner in its type's colour, lettered with its extension. */
export function FileIcon({ name, type }: { name: string; type: string }) {
  const extension = /\.([a-z0-9]{1,4})$/i.exec(name)?.[1]?.toUpperCase();
  return (
    <svg
      className={`file-icon ${type.toLowerCase().replace(" ", "-")}`}
      viewBox="0 0 32 38"
      width={32}
      height={38}
      aria-hidden="true"
    >
      <path d="M3 0h18l11 11v24a3 3 0 0 1-3 3H3a3 3 0 0 1-3-3V3a3 3 0 0 1 3-3Z" />
      <path className="fold" d="M21 0l11 11h-8a3 3 0 0 1-3-3Z" />
      {extension && (
        <text x="16" y="29" textAnchor="middle">
          {extension}
        </text>
      )}
    </svg>
  );
}
