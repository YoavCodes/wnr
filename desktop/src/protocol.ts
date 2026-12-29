import type { Change, Snapshot } from "./view-store";

export const pages = ["index.html", "timer.html", "statistics.html", "preferences.html",
  "custom-dialog.html", "tourguide.html", "about.html", "floating.html",
  "external-title.html", "placeholder.html"] as const;
export type Page = typeof pages[number];
export const primary = ["index.html", "statistics.html", "timer.html"];
export type Invocation = { channel: string; args: unknown[] };
export type RPC = {
  bun: {
    requests: {
      start: { params: { page: string; dark: boolean }; response: Snapshot };
      chooseSound: { params: void; response: string | null };
      readSound: { params: { id: string }; response: { data: string; mime: string } | null };
      invoke: { params: Invocation; response: unknown };
    },
    messages: {
      action: Invocation; update: Change; loaded: string; dark: boolean;
      zoom: number; close: null; external: string; escape: null;
      error: string;
    }
  },
  webview: { requests: {}; messages: { event: Invocation; changed: Change; background: string } }
};

export function canLoad(first: Page, page: string) {
  return first === page || (primary.includes(first) && primary.includes(page));
}

export function allowedRequest(page: Page, name: string) {
  if (name.startsWith("webdav-")) return page === "preferences.html";
  if (name === "week-start") return page === "statistics.html";
  if (name === "fetch-latest-version") return ["index.html", "preferences.html", "about.html"].includes(page);
  return false;
}

export function allowedAction(page: Page, name: string) {
  switch (name) {
    case "custom-dialog":
    case "custom-dialog-action":
    case "custom-dialog-fit": return page === "custom-dialog.html";
    case "delete-all-data":
    case "global-shortcut-set":
    case "open-notification-settings":
    case "settings-win-context-menu":
    case "locker-passcode":
    case "zoom-ratio-change":
    case "theme-color-changed": return page === "preferences.html";
    case "relaunch-dialog": return page === "preferences.html" || primary.includes(page);
    case "floating-conversation":
    case "floating-destroy": return page === "floating.html" || page === "timer.html";
    case "external-title-resize":
    case "external-title-destroy":
    case "sync-timer-win-title": return page === "external-title.html";
    case "update-feedback": return allowedRequest(page, "fetch-latest-version");
    case "alert":
    case "notify":
    case "logger": return true;
    case "emergency-exit-focus": case "fullscreen-dialog-dismissed":
    case "force-long-focus-request": case "focus-mode-settings": case "only-rest-fullscreen":
    case "warning-giver-workend": case "warning-giver-restend": case "warning-giver-all-task-end":
    case "save-recap-entry": case "recap-delete-confirm": case "can-redo-alert":
    case "window-close-chk": case "relauncher": case "window-hide": case "window-minimize":
    case "window-maximize": case "enter-only-rest": case "enter-positive-timing":
    case "about": case "settings": case "tourguide": case "predefined-tasks": case "locker":
    case "open-external-title-win": case "modify-external-title-win":
    case "floating": case "exit-fullscreen": case "only-one-min-left": case "tray-image-change":
    case "progress-bar-set": case "tray-time-set": case "timer-win": case "floating-heartbeat":
      return primary.includes(page);
    default: return false;
  }
}

export function allowedLink(url: unknown) {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    return !parsed.username && !parsed.password && /^(https?|mailto):$/.test(parsed.protocol);
  } catch { return false; }
}
