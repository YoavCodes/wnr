import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _test as webdav } from "../../webdav-sync.js";
import { createStores } from "../src/stores";
import { createViewStores, type Change } from "../src/view-store";

let profile: string;
beforeEach(() => { profile = mkdtempSync(join(tmpdir(), "wnr-test-")); });
afterEach(() => { rmSync(profile, { force: true, recursive: true }); });

function open() {
  const received: Change[] = [];
  const host = createStores(profile, change => received.push(change));
  const store = new host.Store();
  const statistics = new host.Store({ name: "statistics" });
  const recapStore = new host.Store({ name: "recap" });
  return { ...host, store, statistics, recapStore, received };
}

test("settings and caches survive restart under fixed, separate names", () => {
  const { Store, store, statistics, recapStore } = open();
  const timing = new Store({ name: "timing-data" });
  const style = new Store({ name: "style-cache" });
  store.set("hotkey.showOrHide", { name: "showOrHide", value: "Ctrl + H" });
  store.set("introduced-1.35.0-patch", true);
  timing.set("last-recorded-state", { method: 1, title: "First session" });
  timing.set("last-recorded-state.method", 2);
  style.set("win-size", { width: 360, height: 488 });
  statistics.set("2026dec29", { sum: 12 });
  recapStore.set("entries", [{ title: "First session" }]);
  const reopened = open();
  expect(reopened.store.get("hotkey.showOrHide.value")).toBe("Ctrl + H");
  expect(reopened.store.get("introduced-1.35.0-patch")).toBe(true);
  expect(reopened.store.has("2026dec29")).toBe(false);
  expect(reopened.statistics.get("2026dec29.sum")).toBe(12);
  expect(reopened.recapStore.get("entries")).toEqual([{ title: "First session" }]);
  expect(new reopened.Store({ name: "timing-data" }).get("last-recorded-state"))
    .toEqual({ method: 2, title: "First session" });
  expect(new reopened.Store({ name: "style-cache" }).get("win-size.width")).toBe(360);
  expect(reopened.statistics.path).toBe(join(profile, "statistics.json"));
  expect(readdirSync(profile).sort()).toEqual([
    "config.json", "recap.json", "statistics.json", "style-cache.json", "timing-data.json",
  ]);
  if (process.platform !== "win32") expect(statSync(store.path!).mode & 0o777).toBe(0o600);
});

test("readers cannot mutate shared data accidentally, or alias keys across windows", () => {
  const { store, Store } = open();
  const alias = new Store({ name: "wnr-config", cwd: "/ignored" });
  const tasks = [{ name: "Focus" }];
  alias.set("predefined-tasks", tasks);
  tasks[0]!.name = "Late edit";
  const list = store.get("predefined-tasks") as typeof tasks;
  list.pop();
  const all = alias.store;
  delete all["predefined-tasks"];
  expect(store.get("predefined-tasks")).toEqual([{ name: "Focus" }]);
  expect(alias.path).toBe(join(profile, "config.json"));
  store.set("custom", null);
  expect(store.has("custom")).toBe(true);
  expect(store.get("custom", true)).toBeNull();
  store.delete("custom");
  expect(store.get("custom", "missing")).toBe("missing");
  expect(() => store.set("custom", undefined)).toThrow();
});

test("renderer edits use granular messages and receiving a broadcast never echoes", () => {
  const host = open();
  const sent: Change[] = [];
  const view = createViewStores(host.snapshot(), change => {
    sent.push(change);
    host.apply(change);
  });
  const peer = createViewStores(host.snapshot(), () => { throw Error("echo"); });
  const first = new view.Store(), second = new peer.Store();
  first.set("personalization-notification.work-time-end", "Take a break");
  expect(first.get("personalization-notification.work-time-end")).toBe("Take a break");
  host.store.set("hotkey.showOrHide", { value: "Ctrl + H" });
  first.delete("personalization-notification.work-time-end");
  for (const change of host.received) { view.apply(change); peer.apply(change); }
  expect(sent).toHaveLength(2);
  expect(sent[0]).toEqual({ name: "config", op: "set",
    key: "personalization-notification.work-time-end", value: "Take a break" });
  expect(host.received).toHaveLength(3);
  expect(first.store).toEqual(second.store);
  expect(second.has("personalization-notification.work-time-end")).toBe(false);
  expect(second.get("hotkey.showOrHide.value")).toBe("Ctrl + H");
  expect(open().store.store).toEqual(second.store);
});

test("host WebDAV data stays out of every snapshot, event and restored settings backup", () => {
  const account = { url: "https://example.invalid", username: "demo", password: "legacy-fixture" };
  writeFileSync(join(profile, "config.json"), JSON.stringify({ "webdav-sync": account }));
  const host = open();
  expect(host.store.get("webdav-sync.password")).toBe("legacy-fixture");
  expect(host.snapshot().config).toEqual({});
  host.store.delete("webdav-sync.password");
  host.store.set("webdav-sync.autoSyncReady", true);
  host.store.set("webdav-sync-unsynced-exit", { reason: "private" });
  host.store.set({ ...host.store.store, i18n: "ar" });
  expect(host.received).toEqual([{ name: "config", op: "replace", value: { i18n: "ar" } }]);
  const view = createViewStores(host.snapshot(), host.apply);
  const settings = new view.Store();
  settings.clear();
  settings.set({ "webdav-sync.password": "ignored", "webdav-sync": account, sound: 4 });
  expect(settings.store).toEqual({ sound: 4 });
  expect(host.snapshot().config).toEqual({ sound: 4 });
  expect(open().store.get("webdav-sync")).toEqual({
    url: "https://example.invalid", username: "demo", autoSyncReady: true,
  });
  expect(JSON.stringify(host.received)).not.toContain("webdav");
  expect(() => host.apply({ name: "config", op: "set", key: "webdav-sync.url", value: "bad" })).toThrow();
  expect(() => host.store.set("webdav-sync", account)).toThrow();
  expect(readFileSync(host.store.path!, "utf8")).not.toContain("legacy-fixture");
});

test("the upstream WebDAV service updates all stores and rolls them back on invalid data", () => {
  const host = open();
  host.store.set("webdav-sync", { username: "local" });
  host.store.set("i18n", "en");
  const remote = { config: { i18n: "fr" }, statistics: { count: 2 }, recap: { entries: ["first"] } };
  webdav.applyRemoteWebDavPayloadsToStores(host, remote);
  expect(host.store.get("webdav-sync.username")).toBe("local");
  expect(webdav.buildSyncConfigPayloadFromStore(host.store)).toEqual(remote.config);
  expect(host.statistics.store).toEqual(remote.statistics);
  expect(host.recapStore.store).toEqual(remote.recap);
  expect(() => webdav.applyRemoteWebDavPayloadsToStores(host, {
    config: { i18n: "ko" }, statistics: { count: 10 }, recap: { "constructor.bad": true },
  })).toThrow();
  expect(open().snapshot()).toEqual(host.snapshot());
  expect(host.store.get("i18n")).toBe("fr");
  expect(host.store.get("webdav-sync.username")).toBe("local");
  expect(host.statistics.store).toEqual(remote.statistics);
  expect(host.recapStore.store).toEqual(remote.recap);
});

test("unsafe keys and unknown stores or commands fail before data changes", () => {
  const host = open();
  for (const key of ["__proto__.bad", "toString.prototype", "constructor.x", "x..y"]) {
    expect(() => host.store.set(key, true)).toThrow();
  }
  expect(() => host.store.set("tasks", JSON.parse('{"__proto__":true}'))).toThrow();
  expect(() => new host.Store({ name: "../other" })).toThrow();
  expect(() => host.apply({ name: "../../other", op: "clear" } as unknown as Change)).toThrow();
  expect(() => host.apply({ name: "config", op: "unknown" } as unknown as Change)).toThrow();
  expect(readdirSync(profile)).toEqual([]);
  expect(host.received).toEqual([]);
});

test("malformed profile is preserved once and the next save is atomic", () => {
  const path = join(profile, "config.json");
  const raw = Buffer.from([0xff, 0x7b, 0x30]);
  writeFileSync(path, raw);
  const { store } = open();
  expect(store.store).toEqual({});
  expect(readFileSync(path)).toEqual(raw);
  store.set("i18n", "en");
  store.set("i18n", "vi");
  const backups = readdirSync(profile).filter(file => file.endsWith(".bak"));
  expect(backups).toHaveLength(1);
  expect(readFileSync(join(profile, backups[0]!))).toEqual(raw);
  expect(readdirSync(profile).some(file => file.endsWith(".tmp"))).toBe(false);
  expect(open().store.get("i18n")).toBe("vi");
});

test("a stale writer cannot overwrite a newer profile or notify its views", () => {
  const first = open(), second = open();
  first.store.set("sound", 2);
  expect(() => second.store.set("sound", 5)).toThrow("changed on disk");
  expect(second.store.has("sound")).toBe(false);
  expect(second.received).toHaveLength(0);
  expect(open().store.get("sound")).toBe(2);
});

test.skipIf(process.platform === "win32")("refuse symlinks in place of a profile file", () => {
  const target = join(profile, "other");
  writeFileSync(target, "{}");
  const host = open();
  symlinkSync(target, join(profile, "config.json"));
  expect(() => host.store.set("sound", 2)).toThrow();
  expect(() => open()).toThrow();
  expect(readFileSync(target, "utf8")).toBe("{}");
});
