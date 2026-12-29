import { afterAll, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";

let tray: MockTray;
class MockTray {
  listener?: Function;
  menu: any[] = [];
  removed = false;
  constructor(public options: { image: string }) { tray = this; }
  on(name: string, listener: Function) {
    expect(name).toBe("tray-clicked");
    this.listener = listener;
  }
  setMenu(menu: any[]) { this.menu = menu; }
  remove() { this.removed = true; }
}

const displays = [
  { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
  { id: 2, bounds: { x: -900, y: -100, width: 900, height: 600 } },
];
const never = mock(() => { throw new Error("Unexpected system call"); });
mock.module("electrobun/main", () => ({
  Tray: MockTray,
  ApplicationMenu: {}, ContextMenu: {}, Dock: {},
  Utils: { showNotification: never },
  GlobalShortcut: { register: never, unregister: never },
  Screen: { getAllDisplays: () => displays, getPrimaryDisplay: () => displays[0] },
}));

const saved = process.env.PRIVATE_TEST_DISPLAY;
process.env.PRIVATE_TEST_DISPLAY = "mock";
const { globalShortcut, Tray, Menu, screen, powerSaveBlocker, nativeTheme,
  Notification, hasIsolatedBuses, shutdownIntegration } = await import("../src/integration");
if (saved === undefined) delete process.env.PRIVATE_TEST_DISPLAY;
else process.env.PRIVATE_TEST_DISPLAY = saved;
afterAll(shutdownIntegration);

test("tray keeps disabled actions inert and retires the old callbacks on replacement", () => {
  const invoked = mock(() => {});
  const host = new Tray("res/icons/wnrIcon.png");
  expect(tray.options.image.endsWith("wnrIcon.png")).toBe(true);
  const first = Menu.buildFromTemplate([
    { label: "Start", click: invoked },
    { type: "separator" },
    { label: "Statistics", submenu: [
      { label: "Start", click: invoked, enabled: false },
      { label: "Today", click: invoked },
    ] },
  ]);
  host.setContextMenu(first);
  const [start, separator, stats] = tray.menu;
  expect(separator.type).toBe("separator");
  expect(stats.submenu[0].action).toBeUndefined();
  expect(stats.submenu[0].enabled).toBe(false);
  tray.listener!({ data: { action: stats.submenu[1].action } });
  expect(invoked).toHaveBeenCalledTimes(1);
  host.setContextMenu(Menu.buildFromTemplate([{ label: "Timer", click: invoked }]));
  tray.listener!({ data: { action: start.action } });
  expect(invoked).toHaveBeenCalledTimes(1);
  host.setToolTip("20 min");
  if (process.platform !== "darwin") expect(tray.menu[0].label).toBe("20 min");
  host.destroy();
  expect(tray.removed).toBe(true);
});

test("hotkeys normalize the saved modifier notation and release registrations", () => {
  const run = mock(() => {});
  expect(globalShortcut.register("Control + Alt + Shift + S", run)).toBe(true);
  expect(globalShortcut.isRegistered("Ctrl+Shift+Alt+S")).toBe(true);
  expect(globalShortcut.register("Alt+Ctrl+Shift+s", run)).toBe(false);
  expect(globalShortcut.register("S", run)).toBe(false);
  globalShortcut.dispatch("Ctrl + Alt + Shift + s");
  expect(run).toHaveBeenCalledTimes(1);
  expect(globalShortcut.unregister("Ctrl+Alt+Shift+S")).toBe(true);
  globalShortcut.dispatch("Ctrl+Shift+Alt+S");
  expect(run).toHaveBeenCalledTimes(1);
  expect(never).not.toHaveBeenCalled();
});

test("monitor selection follows bounds for offset displays and points in the gap", () => {
  expect(screen.getDisplayNearestPoint({ x: -1, y: 300 }).id).toBe(2);
  expect(screen.getDisplayNearestPoint({ x: 0, y: 300 }).id).toBe(1);
  expect(screen.getDisplayNearestPoint({ x: -1, y: 880 }).id).toBe(1);
  expect(screen.getDisplayNearestPoint({ x: -950, y: -300 }).id).toBe(2);
});

test("theme change notifies once, and notifications are suppressed in isolated runs", () => {
  const updated = mock(() => {});
  nativeTheme.on("updated", updated);
  nativeTheme.setDarkColors(true);
  nativeTheme.setDarkColors(true);
  nativeTheme.off("updated", updated);
  expect(updated).toHaveBeenCalledTimes(1);
  new Notification({ title: "wnr", body: "Rest time" }).show();
  expect(never).not.toHaveBeenCalled();
});

test("stopping a display inhibitor leaves the active timer inhibitor intact", () => {
  const timer = powerSaveBlocker.start("prevent-app-suspension");
  const focus = powerSaveBlocker.start("prevent-display-sleep");
  powerSaveBlocker.stop(focus);
  expect(powerSaveBlocker.isStarted(timer)).toBe(true);
  expect(powerSaveBlocker.isStarted(focus)).toBe(false);
  powerSaveBlocker.stop(timer);
  expect(powerSaveBlocker.isStarted(timer)).toBe(false);
});


test.skipIf(process.platform !== "linux")("private session helper requires both disposable bus paths", () => {
  const dir = mkdtempSync("/tmp/wnr-isolated-");
  try {
    const env = { XDG_RUNTIME_DIR: dir, TMPDIR: dir,
      DBUS_SESSION_BUS_ADDRESS: "unix:path=" + dir + "/no-session",
      DBUS_SYSTEM_BUS_ADDRESS: "unix:path=" + dir + "/no-system-bus" };
    expect(hasIsolatedBuses(env)).toBe(true);
    expect(hasIsolatedBuses({ ...env, DBUS_SYSTEM_BUS_ADDRESS: undefined })).toBe(false);
    expect(hasIsolatedBuses({ ...env, DBUS_SESSION_BUS_ADDRESS: "autolaunch:" })).toBe(false);
    expect(hasIsolatedBuses({ ...env, TMPDIR: "/tmp" })).toBe(false);
    writeFileSync(dir + "/no-session", "");
    expect(hasIsolatedBuses(env)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
