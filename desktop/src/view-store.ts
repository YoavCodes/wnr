// The original scripts read their settings synchronously while constructing the
// page. Each WebView gets a copy and sends individual mutations to the Bun host.
export const names = ["config", "statistics", "recap", "style-cache", "timing-data"] as const;
export type StoreName = typeof names[number];
export type Data = Record<string, unknown>;
export type Snapshot = Record<StoreName, Data>;
export type Change = { name: StoreName } & (
  | { op: "set"; key: string; value: unknown }
  | { op: "delete"; key: string }
  | { op: "clear" }
  | { op: "merge" | "replace"; value: Data }
);

export function checkName(name: string): asserts name is StoreName {
  if (!names.includes(name as StoreName)) throw new TypeError("Unknown wnr store");
}

// WebDAV has dedicated, settings-only IPC. Ordinary renderer snapshots and
// clipboard backup/imports must never expose or replace its host-side state.
export function privateKey(key: string) {
  return /^webdav-sync(?:-unsynced-exit)?(?:\.|$)/.test(key);
}

export function visible(data: Data): Data {
  return Object.fromEntries(Object.entries(data).filter(([key]) => !privateKey(key)));
}

export function viewChange(change: Change): Change {
  checkName(change.name);
  if (change.op === "set" || change.op === "delete") {
    if (privateKey(change.key)) throw new TypeError("Protected wnr setting");
  } else if (change.op === "merge" || change.op === "replace") {
    if (!record(change.value)) throw new TypeError("Expected a settings object");
    return { name: change.name, op: change.op, value: visible(change.value) };
  }
  return change;
}

function segments(key: string) {
  if (typeof key !== "string") throw new TypeError("Expected a string store key");
  const parts = key.split(".");
  for (const part of parts) {
    if (!part || part === "__proto__" || part === "constructor" || part === "prototype") {
      throw new TypeError("Invalid wnr store key");
    }
  }
  return parts;
}

function clone<T>(value: T): T {
  // Match the JSON representation used for snapshots, messages and disk.
  return JSON.parse(JSON.stringify(value), (key, item) => {
    if (key) segments(key);
    return item;
  });
}

function record(value: unknown): value is Data {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function copyData(value: unknown) {
  if (!record(value)) throw new TypeError("Expected a settings object");
  return clone(value);
}

function read(data: Data, key: string) {
  let value: unknown = data;
  for (const part of segments(key)) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, part)) return undefined;
    value = (value as Data)[part];
  }
  return value;
}

function write(data: Data, key: string, value: unknown, remove = false) {
  const parts = segments(key);
  const last = parts.pop()!;
  let parent = data;
  for (const part of parts) {
    if (!Object.hasOwn(parent, part) || !record(parent[part])) {
      if (remove) return;
      parent[part] = {};
    }
    parent = parent[part] as Data;
  }
  if (remove) delete parent[last];
  else {
    if (value === undefined) throw new TypeError("Use delete to clear a setting");
    parent[last] = clone(value);
  }
}

// Never mutate a previously visible snapshot. Validation or write failures
// leave it intact, including when applying a remote backup.
export function changed(data: Data, change: Change): Data {
  checkName(change.name);
  if (change.op === "clear") return {};
  if (change.op === "replace") return copyData(change.value);
  const next = copyData(data);
  switch (change.op) {
    case "set": write(next, change.key, change.value); break;
    case "delete": write(next, change.key, undefined, true); break;
    case "merge":
      if (!record(change.value)) throw new TypeError("Expected a settings object");
      for (const [key, value] of Object.entries(change.value)) write(next, key, value);
      break;
    default: throw new TypeError("Unknown wnr store operation");
  }
  return next;
}

export function storeClass(
  getData: (name: StoreName) => Data,
  mutate: (change: Change) => void,
  filePath?: (name: StoreName) => string,
) {
  return class Store {
    readonly name: StoreName;
    readonly path?: string;
    constructor({ name = "config" }: { name?: string; cwd?: string } = {}) {
      // Portable installations use different names. The target directory is
      // always the host's private profile, never a renderer-provided cwd.
      if (name === "wnr-config" || name === "wnr-statistics" || name === "wnr-recap") name = name.slice(4);
      checkName(name);
      this.name = name;
      this.path = filePath?.(name);
    }
    get store() { return copyData(getData(this.name)); }
    set store(value: Data) { mutate({ name: this.name, op: "replace", value }); }
    get(key: string, fallback?: unknown) {
      const value = read(getData(this.name), key);
      return value === undefined ? fallback : clone(value);
    }
    has(key: string) { return read(getData(this.name), key) !== undefined; }
    set(key: string | Data, value?: unknown) {
      if (typeof key === "string") mutate({ name: this.name, op: "set", key, value });
      else mutate({ name: this.name, op: "merge", value: key });
      return this;
    }
    delete(key: string) { mutate({ name: this.name, op: "delete", key }); }
    clear() { mutate({ name: this.name, op: "clear" }); }
  };
}

export function createViewStores(snapshot: Snapshot, send: (change: Change) => void) {
  const data = Object.fromEntries(names.map(name => [name, copyData(visible(snapshot[name]))])) as Snapshot;
  function apply(change: Change) {
    change = viewChange(change);
    data[change.name] = changed(data[change.name], change);
  }
  const Store = storeClass(name => data[name], change => {
    change = viewChange(change);
    const next = changed(data[change.name], change);
    send(clone(change));
    data[change.name] = next;
  });
  return { Store, apply };
}
