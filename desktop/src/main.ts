import Electrobun, { Utils } from "electrobun/main";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import register from "../../main.js";
import * as integration from "./integration";
import { language } from "./language";
import { createStores } from "./stores";
import { createAudioFiles } from "./audio-files";
import { claimInstance } from "./instance";
import { createWindows, ControllerEvents } from "./windows";
import { allowedLink } from "./protocol";

const isolated = !!process.env.PRIVATE_TEST_DISPLAY;
const profile = Utils.paths.userData;
const resourceRoot = join(import.meta.dir, "..");
const launcher = join(resourceRoot, "../..", process.platform === "darwin" ? "MacOS/launcher"
  : process.platform === "win32" ? "bin/launcher.exe" : "bin/launcher");
const keytar = isolated ? null : {
  getPassword(service: string, name: string) { return Bun.secrets.get({ service: service + ".electrobun", name }); },
  setPassword(service: string, name: string, value: string) {
    return Bun.secrets.set({ service: service + ".electrobun", name, value });
  },
  deletePassword(service: string, name: string) {
    return Bun.secrets.delete({ service: service + ".electrobun", name });
  },
};

function openExternal(url: string) {
  if (!isolated && (allowedLink(url) || url === "ms-settings:notifications" ||
      url === "x-apple.systempreferences:com.apple.preference.notifications")) Utils.openExternal(url);
}

async function start() {
  let quitting = false, relaunch = false, ready = false;
  const launches: string[][] = [];
  const events = new EventEmitter();
  const release = await claimInstance(profile, process.argv, argv => {
    if (ready) events.emit("second-instance", {}, argv);
    else launches.push(argv);
  });
  if (!release) return Utils.quit();
  process.once("exit", release);
  const i18n = language();
  const ipcMain = new ControllerEvents();
  const audio = createAudioFiles(profile, async () => (await Utils.openFileDialog({
    canChooseFiles: true, canChooseDirectory: false, allowsMultipleSelection: false,
    allowedFileTypes: "mp3,wav,ogg,flac,m4a",
  }))[0]);
  const stores = createStores(profile, change => {
    for (const win of windows) if (win.hasPage()) win.rpc.send.changed(change);
  });
  const { BrowserWindow, windows } = createWindows(ipcMain, stores, audio, openExternal);
  const app = Object.assign(events, {
    dock: integration.dock, isPackaged: true,
    isInApplicationsFolder: () => launcher.startsWith("/Applications/"),
    getLocale: () => Intl.DateTimeFormat().resolvedOptions().locale,
    isReady: () => true,
    requestSingleInstanceLock: () => !!release,
    getPath(name: string) {
      if (name === "userData") return profile;
      if (name === "exe") return launcher;
      throw Error("Unknown wnr path");
    },
    focus() { for (const win of windows) if (win.isPrimary()) win.focus(); },
    relaunch() { relaunch = true; },
    exit() {
      if (quitting) return;
      quitting = true;
      app.emit("will-quit");
      integration.shutdownIntegration();
      release();
      if (relaunch) Bun.spawn([launcher], { detached: true, stdio: ["ignore", "ignore", "ignore"] }).unref();
      Utils.quit();
    },
  });
  ipcMain.handle("week-start", () => Utils.showMessageBox({
    title: "wnr", type: "warning", message: i18n.__("start-from-which-day"),
    detail: i18n.__("can-be-modified-in-settings-later"),
    buttons: [i18n.__("dropdown-from-monday"), i18n.__("dropdown-from-sunday"), i18n.__("cancel")],
    cancelId: 2,
  }));
  register({
    ...integration, app, BrowserWindow, ipcMain, resourceRoot, shell: { openExternal },
    // Bun can inline NODE_ENV as development even in a stable package.
    // Keep the quit confirmation and focus protections in the shared code.
    mode: "production", Store: stores.Store, keytar, i18n, disableSystemActions: isolated, deferInitialPage: true,
  });
  Electrobun.events.on("before-quit", event => {
    if (quitting) return;
    event.response = { allow: false };
    queueMicrotask(() => app.emit("before-quit", { preventDefault() {} }));
  });
  Electrobun.events.on("reopen", () => app.emit("activate"));
  integration.initIntegration();
  for (const listener of app.listeners("ready")) await listener.call(app);
  ready = true;
  for (const argv of launches) app.emit("second-instance", {}, argv);
}

start().catch(error => {
  console.error("wnr startup failed", error);
  Utils.quit();
});
