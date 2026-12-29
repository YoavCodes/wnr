import { Electroview } from "../.hutch/devkit/api/browser/index.ts";
import { createViewStores, type Change } from "./view-store";
import { createSounds } from "./sounds";
import { language } from "./language";
import type { RPC, Invocation } from "./protocol";

const page = location.pathname.slice(1);
const listeners = new Map<string, Set<Function>>();
const pending: Change[] = [];
let stores: ReturnType<typeof createViewStores>;
const rpc = Electroview.defineRPC<RPC>({
  maxRequestTime: 120_000,
  handlers: {
    requests: {},
    messages: {
      event: ({ channel, args }: Invocation) => {
        for (const handler of listeners.get(channel) ?? []) handler({}, ...args);
      },
      changed: change => {
        if (!stores) return void pending.push(change);
        stores.apply(change);
        if (hasAudio && change.name === "config" &&
          (!("key" in change) || change.key.startsWith("custom-"))) void sounds.refresh(new stores.Store());
      },
      background: color => document.documentElement.style.backgroundColor = color,
    }
  }
});
const webview = new Electroview({ rpc });
const receiver = window.__electrobun!.receiveMessageFromHost;
function on(channel: string, callback: Function) {
  if (!listeners.has(channel)) listeners.set(channel, new Set());
  listeners.get(channel)!.add(callback);
}
function once(channel: string, callback: Function) {
  function receive(...args: unknown[]) {
    listeners.get(channel)?.delete(receive);
    callback(...args);
  }
  on(channel, receive);
}
function invoke(channel: string, ...args: unknown[]) {
  return rpc.request.invoke({ channel, args });
}
function send(channel: string, ...args: unknown[]) {
  rpc.send.action({ channel, args });
}

const platform = process.platform;
const desktop = {
  ipcRenderer: { send, invoke, on, once },
  shell: { openExternal: (url: string) => rpc.send.external(url) },
  webFrame: { setZoomFactor: (factor: number) => rpc.send.zoom(factor) },
};
const remote = {
  dialog: { showMessageBox: () => invoke("week-start") },
};
const translations = language();

// Resolve the finite set of dependencies used by the original scripts. Views
// have neither a Node loader nor a general-purpose remote host object.
function load(name: string) {
  switch (name) {
    case "electron": return desktop;
    case "@electron/remote": return remote;
    case "electron-store": return stores.Store;
    case "i18n": return translations;
    case "jquery/dist/jquery.slim.min.js": return require("jquery/dist/jquery.slim.min.js");
    case "bootstrap/dist/js/bootstrap.min.js": return require("bootstrap/dist/js/bootstrap.min.js");
    case "popper.js": return require("popper.js");
    case "@eastdesire/jscolor": return require("@eastdesire/jscolor");
    case "node-shi": return require("node-shi");
    case "cmd-or-ctrl": return require("cmd-or-ctrl");
    case "compare-version": return require("compare-version");
    case "copy-to-clipboard": return require("copy-to-clipboard");
    case "crypto-js/aes": return require("crypto-js/aes");
    case "crypto-js/enc-utf8": return require("crypto-js/enc-utf8");
    case "crypto-js/md5": return require("crypto-js/md5");
    case "./duration": return require("../../duration.js");
    case "./percentage-break": return require("../../percentage-break.js");
    case "./predefined-tasks": return require("../../predefined-tasks.js");
    case "./language": return require("../../language.js");
    case "./update.json": return require("../../update.json");
    case "./package.json": return require("../../package.json");
    case "./update-language": return require("../../update-language.js");
    case "./inactivity-duration": return require("../../inactivity-duration.js");
    case "path": return { join: (...parts: string[]) => {
      const path = parts.join("/").replace(/[\\/]+/g, "/");
      return path.endsWith("/res/sound/only-one.wav") ? sounds.reminderPath() : path;
    }};
    case "./end-sound": return sounds.endSound;
    default: throw Error("Unknown wnr module " + name);
  }
}

const theme = matchMedia("(prefers-color-scheme: dark)");
const sounds = createSounds(rpc.request);
const hasAudio = page === "preferences.html" || page === "timer.html";

async function boot() {
  const content = JSON.parse(document.getElementById("source")!.textContent!);
  const initial = await rpc.request.start({ page, dark: theme.matches });
  stores = createViewStores(initial, change => rpc.send.update(change));
  for (const change of pending.splice(0)) stores.apply(change);
  if (hasAudio) await sounds.refresh(new stores.Store());
  // Restore the original document as a parser stream. wnr uses document.write
  // for translated text and relies on script order before DOMContentLoaded.
  document.open();
  Object.assign(window, {
    require: load, __dirname: ".", process: { platform, env: { NODE_ENV: "production" }, versions: { electrobun: true } },
    close: () => rpc.send.close(null),
  });
  theme.addEventListener("change", event => rpc.send.dark(event.matches));
  window.addEventListener("keydown", event => {
    if (event.key === "Escape") rpc.send.escape(null);
  });
  window.addEventListener("error", event => {
    if (event.message) rpc.send.error(event.message + " " + event.filename + ":" + event.lineno);
  });
  window.addEventListener("unhandledrejection", event => rpc.send.error(String(event.reason)));
  document.addEventListener("click", event => {
    const a = (event.target as Element)?.closest("a");
    if (a && /^(https?:|mailto:)/i.test(a.href)) {
      event.preventDefault();
      rpc.send.external(a.href);
    }
  });
  if (page === "preferences.html" && platform === "linux") {
    window.addEventListener("contextmenu", event => event.stopImmediatePropagation(), true);
  }
  window.addEventListener("load", () => {
    // WebKit runs Electrobun's preload again on document.open(). Reattach
    // the existing RPC peer and drain any packets buffered by that preload.
    if (window.__electrobun!.receiveMessageFromHost !== receiver) webview.init();
    rpc.send.loaded(page);
  }, { once: true });
  document.write(content);
  if (page === "preferences.html") {
    window.addEventListener("load", () => sounds.install(new stores.Store(), key => translations.__(key)), { once: true });
  }
  document.close();
}
boot().catch(error => {
  document.body.textContent = "wnr could not open its local view.";
  rpc.send.error(String(error));
});
