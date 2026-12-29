import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  changed, checkName, copyData, names, storeClass, visible, privateKey, viewChange,
  type Change, type Data, type Snapshot, type StoreName,
} from "./view-store";

function readFile(path: string) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return undefined;
  if (!entry.isFile()) throw new Error("wnr settings must be regular files");
  return readFileSync(path);
}

function openFile(path: string) {
  let original = readFile(path);
  let data: Data = {};
  let damaged = false;
  if (original !== undefined) {
    try { data = copyData(JSON.parse(original.toString("utf8"))); }
    catch { damaged = true; }
  }
  function save(next: Data) {
    const bytes = Buffer.from(JSON.stringify(next, null, 2) + "\n");
    const current = readFile(path);
    if (current === undefined ? original !== undefined : !original?.equals(current)) {
      throw new Error("wnr settings changed on disk. Reopen the app before saving.");
    }
    if (original?.equals(bytes)) return false;
    const prefix = path + "." + randomUUID();
    if (damaged && original !== undefined) {
      writeFileSync(prefix + ".bak", original, { mode: 0o600, flag: "wx" });
      damaged = false;
    }
    const tmp = prefix + ".tmp";
    try {
      writeFileSync(tmp, bytes, { mode: 0o600, flag: "wx" });
      renameSync(tmp, path);
    } finally {
      rmSync(tmp, { force: true });
    }
    data = next;
    original = bytes;
    return true;
  }
  return { path, read: () => data, save };
}

export function createStores(directory: string, onChange: (change: Change) => void) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!lstatSync(directory).isDirectory()) throw new Error("Invalid wnr profile directory");
  const files = new Map(names.map(name => [name, openFile(join(directory, name + ".json"))]));
  const read = (name: StoreName) => files.get(name)!.read();
  function snapshot(): Snapshot {
    return Object.fromEntries(names.map(name => [name, copyData(visible(read(name)))])) as Snapshot;
  }

  function commit(change: Change, fromView = false) {
    checkName(change.name);
    const name = change.name;
    const current = read(name);
    const next = changed(current, change);
    if (fromView) {
      // A settings backup can contain an old WebDAV account. Preserve local
      // host-only data even when the view imports a backup via clear + set.
      for (const [key, value] of Object.entries(current)) if (privateKey(key)) next[key] = value;
    }
    // An existing legacy password can only be migrated by webdav-sync.js.
    // Never introduce a new plaintext password from a restored snapshot.
    const account = next["webdav-sync"] as Data | undefined;
    const previous = current["webdav-sync"] as Data | undefined;
    if (account?.password !== undefined && account.password !== previous?.password) {
      throw new TypeError("Use the credential service for WebDAV passwords");
    }
    if (!files.get(name)!.save(next)) return;
    // Build the outgoing message from the validated operation, never forward
    // additional fields from a renderer or a full unfiltered WebDAV payload.
    if (change.op === "set" || change.op === "delete") {
      if (privateKey(change.key)) return;
      onChange(change.op === "set" ? { name, op: "set", key: change.key, value: change.value }
        : { name, op: "delete", key: change.key });
    } else if (change.op === "clear") onChange({ name, op: "clear" });
    else onChange({ name, op: "replace", value: copyData(visible(next)) });
  }
  const Store = storeClass(read, change => commit(change), name => files.get(name)!.path);
  return { Store, snapshot, apply: (change: Change) => commit(viewChange(change), true) };
}
