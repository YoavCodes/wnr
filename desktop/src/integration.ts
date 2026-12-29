// The host keeps wnr's platform-independent timer and menu actions in main.js.
// Only the adapters below know how to reach the OS.
import { EventEmitter } from "node:events";
import { basename, join } from "node:path";
import { existsSync } from "node:fs";
import {
  ApplicationMenu, ContextMenu, Dock, GlobalShortcut, Screen, Tray as NativeTray,
  Utils, type Display, type MenuItemConfig, type Point,
} from "electrobun/main";

const isolated = process.env.PRIVATE_TEST_DISPLAY !== undefined;
const platform = process.platform;
type ClickEvent = { data?: { action?: string } };
type Entry = {
  label?: string; type?: string; enabled?: boolean; role?: string;
  accelerator?: string; click?: () => void; submenu?: Entry[];
};
type Item = {
  type: "normal"; label: string; enabled: boolean; action?: string;
  role?: string; accelerator?: string; submenu?: ItemList;
};
type ItemList = (Item | { type: "separator" })[];

// Use opaque IDs instead of translated labels. Every menu replacement drops
// the callbacks of the preceding generation, including disabled actions.
let nextAction = 0;
export class Menu {
  readonly items: ItemList;
  private readonly handlers = new Map<string, () => void>();

  static buildFromTemplate(entries: Entry[]) { return new Menu(entries); }
  constructor(entries: Entry[]) {
    const convert = (input: Entry[], enabled = true): ItemList => input.map(entry => {
      if (entry.type === "separator") return { type: "separator" };
      const item: Item = {
        type: "normal", label: entry.label ?? "", enabled: enabled && entry.enabled !== false,
      };
      if (entry.accelerator) item.accelerator = entry.accelerator.replace("CmdOrCtrl", "CommandOrControl");
      if (entry.submenu) item.submenu = convert(entry.submenu, item.enabled);
      else if (entry.role) item.role = entry.role;
      else if (entry.click && item.enabled) {
        item.action = "wnr-" + ++nextAction;
        this.handlers.set(item.action, entry.click);
      } else item.enabled = false;
      return item;
    });
    this.items = convert(entries);
  }

  run(action?: string) { if (action) this.handlers.get(action)?.(); }

  static setApplicationMenu(menu: Menu) {
    if (platform !== "darwin") return;
    appMenu = menu;
    ApplicationMenu.setApplicationMenu(menu.items);
  }

  popup() {
    // WebKit provides Linux text-editing menus directly.
    if (platform === "linux") return;
    contextMenu = this;
    ContextMenu.showContextMenu(this.items);
  }
}

let appMenu: Menu | undefined, dockMenu: Menu | undefined, contextMenu: Menu | undefined;
export const dock = {
  setMenu(menu: Menu) {
    dockMenu = menu;
    return Dock.setMenu(menu.items);
  },
  setProgress: Dock.setProgress,
  setBadge: Dock.setBadge,
};

function trayPath(input: string) {
  const directory = join(import.meta.dir, "../views/wnr/res/icons");
  const path = join(directory, basename(input.replaceAll("\\", "/")));
  return existsSync(path) ? path : join(directory, "wnrIcon.png");
}
export const nativeImage = { createFromPath: (path: string) => path };

export class Tray extends EventEmitter {
  private readonly tray: NativeTray;
  private menu?: Menu;
  private tooltip = "";
  constructor(image: string) {
    super();
    this.tray = new NativeTray({ image: trayPath(image), template: platform === "darwin" });
    this.tray.on("tray-clicked", (event: ClickEvent) => {
      const action = event.data?.action;
      if (action) this.menu?.run(action);
      else this.emit("click");
    });
  }
  setContextMenu(menu: Menu) {
    this.menu = menu;
    this.refresh();
  }
  setToolTip(text: string) {
    if (text === this.tooltip) return;
    this.tooltip = text;
    if (platform !== "darwin") this.refresh();
  }
  private refresh() {
    if (!this.menu) return;
    // Linux AppIndicators do not expose a portable tooltip. Put timer status
    // at the top of their menu instead of widening the panel on each tick.
    const menu: MenuItemConfig[] = [...this.menu.items];
    if (platform !== "darwin" && this.tooltip && this.tooltip !== "wnr")
      menu.unshift({ type: "normal", label: this.tooltip, enabled: false }, { type: "separator" });
    this.tray.setMenu(menu);
  }
  setTitle(text: string) { this.tray.setTitle(text); }
  setImage(path: string) { this.tray.setImage(trayPath(path)); }
  destroy() {
    this.menu = undefined;
    this.removeAllListeners();
    this.tray.remove();
  }
}

const notifications = new Map<string, Notification>();
export class Notification extends EventEmitter {
  static isSupported() { return true; }
  constructor(private readonly options: { title: string; body: string }) { super(); }
  show() {
    if (isolated) return;
    try {
      const id = Utils.showNotification({ title: String(this.options.title), body: String(this.options.body) });
      // Electrobun currently forwards notification clicks only on macOS.
      if (platform === "darwin") {
        if (notifications.size >= 32) notifications.delete(notifications.keys().next().value!);
        notifications.set(id, this);
      }
    } catch (error) { this.emit("failed", {}, error); }
  }
}

export const notifier = {
  notify(options: { title: string; message: string }, click: () => void) {
    const notification = new Notification({ title: options.title, body: options.message });
    notification.once("click", click);
    notification.show();
  },
};

const accelerators = new Map<string, () => void>();
const modifiers = ["Command", "Control", "Alt", "Shift", "Super"];
const aliases = new Map([
  ["CMD", "Command"], ["COMMAND", "Command"], ["CONTROL", "Control"], ["CTRL", "Control"],
  ["ALT", "Alt"], ["SHIFT", "Shift"], ["WIN", "Super"], ["SUPER", "Super"],
]);

function accelerator(input: unknown) {
  if (typeof input !== "string" || input.length > 100) return "";
  const parts = input.toUpperCase().split(/\s*\+\s*/);
  const key = parts.pop();
  if (!key || !parts.length || parts.some(part => !aliases.has(part))) return "";
  const keys = parts.map(part => aliases.get(part));
  const suffix = key === " " ? "Space" : key;
  return [...modifiers.filter(mod => keys.includes(mod)), suffix].join("+");
}

export const globalShortcut = {
  register(input: string, handler: () => void) {
    const key = accelerator(input);
    if (!key || accelerators.has(key)) return false;
    if (!isolated && !GlobalShortcut.register(key, handler)) return false;
    accelerators.set(key, handler);
    return true;
  },
  isRegistered(input: string) { return accelerators.has(accelerator(input)); },
  unregister(input: string) {
    const key = accelerator(input);
    if (!accelerators.has(key)) return false;
    if (!isolated && !GlobalShortcut.unregister(key)) return false;
    return accelerators.delete(key);
  },
  unregisterAll() {
    for (const key of accelerators.keys()) if (!isolated) GlobalShortcut.unregister(key);
    accelerators.clear();
  },
  dispatch(input: string) { accelerators.get(accelerator(input))?.(); },
};

export const nativeTheme = Object.assign(new EventEmitter(), {
  shouldUseDarkColors: false,
  setDarkColors(dark: boolean) {
    if (typeof dark !== "boolean" || dark === this.shouldUseDarkColors) return;
    this.shouldUseDarkColors = dark;
    this.emit("updated");
  },
});

function distance({ x, y }: Point, { bounds: b }: Display) {
  const dx = Math.max(b.x - x, 0, x - b.x - b.width + 1);
  const dy = Math.max(b.y - y, 0, y - b.y - b.height + 1);
  return dx * dx + dy * dy;
}

export const screen = Object.assign(new EventEmitter(), {
  getAllDisplays: Screen.getAllDisplays,
  getDisplayNearestPoint(point: Point) {
    const displays = Screen.getAllDisplays();
    return displays.length ? displays.reduce((closest, next) =>
      distance(point, next) < distance(point, closest) ? next : closest) : Screen.getPrimaryDisplay();
  },
});

let displayTimer: ReturnType<typeof setInterval> | undefined;
function monitorDisplays() {
  let previous = Screen.getAllDisplays();
  displayTimer = setInterval(() => {
    const current = Screen.getAllDisplays();
    if (!current.length) return;
    for (const display of previous)
      if (!current.some(d => d.id === display.id)) screen.emit("display-removed", {}, display);
    for (const display of current)
      if (!previous.some(d => d.id === display.id)) screen.emit("display-added", {}, display);
    previous = current;
  }, 2500);
  displayTimer.unref();
}

export const powerMonitor = new EventEmitter();
type Blocker = "prevent-app-suspension" | "prevent-display-sleep";
type Mode = "none" | "application" | "display";
const blockers = new Map<number, Blocker>();
let nextBlocker = 0;
let currentMode: Mode = "none";
let caffeinate: ReturnType<typeof Bun.spawn> | undefined;
let writeMode: ((mode: Mode) => void) | undefined;

function updateInhibitor() {
  const mode: Mode = !blockers.size ? "none" :
    [...blockers.values()].includes("prevent-display-sleep") ? "display" : "application";
  if (mode === currentMode) return;
  currentMode = mode;
  if (isolated) return;
  try {
    if (platform === "linux") writeMode?.(mode);
    if (platform === "darwin") {
      caffeinate?.kill();
      caffeinate = mode === "none" ? undefined :
        Bun.spawn(["/usr/bin/caffeinate", mode === "display" ? "-di" : "-i", "-w", String(process.pid)]);
    }
    if (platform === "win32") {
      const { dlopen, FFIType } = require("bun:ffi");
      const kernel = dlopen("kernel32.dll", {
        SetThreadExecutionState: { args: [FFIType.u32], returns: FFIType.u32 },
      });
      try {
        // ES_CONTINUOUS, plus SYSTEM_REQUIRED and optionally DISPLAY_REQUIRED.
        kernel.symbols.SetThreadExecutionState(0x80000000 + (mode === "display" ? 3 : mode === "application" ? 1 : 0));
      } finally { kernel.close(); }
    }
  } catch (error) { console.warn("Could not change sleep inhibition", error); }
}

export const powerSaveBlocker = {
  start(type: Blocker) {
    blockers.set(++nextBlocker, type);
    updateInhibitor();
    return nextBlocker;
  },
  isStarted(id: number) { return blockers.has(id); },
  stop(id: number) {
    blockers.delete(id);
    updateInhibitor();
  },
};

let stopSession: (() => void) | undefined;
async function monitorSession() {
  const session = Bun.spawn([join(import.meta.dir, "../session")], {
    stdin: "pipe", stdout: "pipe", stderr: "inherit",
  });
  writeMode = mode => {
    session.stdin.write(mode + "\n");
    session.stdin.flush();
  };
  stopSession = () => { session.stdin.end(); };
  if (currentMode !== "none") writeMode(currentMode);
  let pending = "";
  try {
    for await (const bytes of session.stdout) {
      pending += Buffer.from(bytes).toString("ascii");
      const lines = pending.split("\n");
      pending = lines.pop()!;
      for (const line of lines) {
        if (line === "locked") powerMonitor.emit("lock-screen");
        if (line === "unlocked") powerMonitor.emit("unlock-screen");
        if (line === "shutdown") powerMonitor.emit("shutdown", { preventDefault() {} });
        if (line === "inhibition-unavailable") console.warn("Desktop rejected the sleep inhibitor.");
      }
    }
  } finally {
    writeMode = undefined;
    stopSession = undefined;
    session.stdin.end();
    await session.exited;
  }
}

let started = false;
let unsubscribeNotifications: (() => void) | undefined;
let unsubscribeDock: (() => void) | undefined;
// A GUI fixture can exercise the real helper only with both bus endpoints
// explicitly mapped to absent sockets in the disposable runtime directory.
export function hasIsolatedBuses(env: Record<string, string | undefined>) {
  const dir = env.XDG_RUNTIME_DIR;
  return !!dir && dir === env.TMPDIR && /^\/tmp\/[a-zA-Z0-9_-]+$/.test(dir) &&
    env.DBUS_SESSION_BUS_ADDRESS === "unix:path=" + dir + "/no-session" &&
    env.DBUS_SYSTEM_BUS_ADDRESS === "unix:path=" + dir + "/no-system-bus" &&
    !existsSync(join(dir, "no-session")) && !existsSync(join(dir, "no-system-bus"));
}
export function initIntegration() {
  if (started) return;
  started = true;
  ApplicationMenu.on("application-menu-clicked", (e: ClickEvent) => appMenu?.run(e.data?.action));
  ContextMenu.on("context-menu-clicked", (e: ClickEvent) => contextMenu?.run(e.data?.action));
  if (platform === "darwin") {
    unsubscribeDock = Dock.on("dock-menu-clicked", e => dockMenu?.run(e.data.action));
    unsubscribeNotifications = Utils.onNotificationClick(({ id }) => {
      const item = notifications.get(id);
      notifications.delete(id);
      item?.emit("click", {});
    });
  }
  monitorDisplays();
  if (platform === "linux" && (!isolated || hasIsolatedBuses(process.env))) {
    monitorSession().catch(error => console.warn("Session monitor unavailable", error));
  }
}

export function shutdownIntegration() {
  if (displayTimer) clearInterval(displayTimer);
  globalShortcut.unregisterAll();
  unsubscribeNotifications?.();
  unsubscribeDock?.();
  notifications.clear();
  blockers.clear();
  updateInhibitor();
  stopSession?.();
}
