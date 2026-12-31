// Chromium's Promise APIs and Firefox's browser APIs share this small boundary.
// No browser-specific behavior belongs in rules or capture policy.
export interface Event<T extends unknown[]> {
  addListener(listener: (...args: T) => unknown, ...options: unknown[]): void;
}
export interface DownloadItem {
  id: number;
  url: string;
  finalUrl?: string;
  filename: string;
  fileSize: number;
  totalBytes?: number;
  byExtensionId?: string;
  incognito?: boolean;
  state: string;
}
export interface Tab {
  id?: number;
  url?: string;
  title?: string;
  incognito?: boolean;
}
export interface NativePort {
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: Event<[unknown]>;
  onDisconnect: Event<[]>;
}
export interface Browser {
  runtime: {
    id: string;
    lastError?: { message?: string };
    getURL(path: string): string;
    connectNative(name: string): NativePort;
    sendMessage(message: unknown): Promise<unknown>;
    onMessage: Event<
      [
        unknown,
        { id?: string; url?: string; frameId?: number; tab?: Tab },
        (response: unknown) => void,
      ]
    >;
    onInstalled: Event<[]>;
    onStartup: Event<[]>;
    openOptionsPage(): Promise<void>;
  };
  downloads: {
    onCreated: Event<[DownloadItem]>;
    onChanged: Event<
      [{ id: number; filename?: { current?: string }; state?: { current?: string } }]
    >;
    cancel(id: number): Promise<void>;
    search?(query: { id: number }): Promise<DownloadItem[]>;
    erase?(query: { id: number }): Promise<number[]>;
    download(input: { url: string }): Promise<number>;
  };
  tabs: {
    query(input: { active: boolean; currentWindow: boolean }): Promise<Tab[]>;
    sendMessage(
      tabId: number,
      message: unknown,
      options: { frameId: number },
    ): Promise<unknown>;
  };
  storage: {
    local: {
      get(key: string | string[]): Promise<Record<string, unknown>>;
      set(value: Record<string, unknown>): Promise<void>;
    };
  };
  permissions: {
    request(input: {
      permissions?: string[];
      origins?: string[];
    }): Promise<boolean>;
    contains(input: {
      permissions?: string[];
      origins?: string[];
    }): Promise<boolean>;
    onRemoved: Event<[unknown]>;
    onAdded: Event<[unknown]>;
  };
  scripting: {
    executeScript<T>(input: {
      target: { tabId: number; allFrames?: boolean; frameIds?: number[] };
      world?: "MAIN" | "ISOLATED";
      func: () => T;
    }): Promise<{ result: T }[]>;
    registerContentScripts(
      input: { id: string; matches: string[]; js: string[]; runAt: string }[],
    ): Promise<void>;
    unregisterContentScripts(input: { ids: string[] }): Promise<void>;
  };
  cookies: {
    getAll(input: { url: string }): Promise<{ name: string; value: string }[]>;
  };
  webRequest: {
    onBeforeSendHeaders: Event<
      [
        {
          url: string;
          tabId: number;
          requestHeaders?: { name: string; value?: string }[];
        },
      ]
    >;
    onBeforeRequest: Event<
      [{ url: string; tabId: number; frameId: number; type: string }]
    >;
  };
  contextMenus: ContextMenus;
  /** Firefox's native name; `contextMenus` is an alias there. */
  menus?: ContextMenus;
  action?: {
    setBadgeText(input: { text: string; tabId?: number }): Promise<void>;
    setBadgeBackgroundColor(input: { color: string; tabId?: number }): Promise<void>;
    setTitle(input: { title: string; tabId?: number }): Promise<void>;
  };
}
export interface ContextMenus {
  create(input: { id: string; title: string; contexts: string[] }): void;
  removeAll(): Promise<void>;
  onClicked: Event<
    [
      { menuItemId: string | number; linkUrl?: string; srcUrl?: string },
      Tab | undefined,
    ]
  >;
}
declare const browser: Browser | undefined;
declare const chrome: Browser;
const native = typeof browser !== "undefined" ? browser : chrome;
// Firefox exposes contextMenus as an alias for menus; manifests alone differ.
export const api: Browser = native;
