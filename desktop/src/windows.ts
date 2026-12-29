import { EventEmitter } from "node:events";
import { BrowserWindow as Window, BrowserView } from "electrobun/main";
import { dock, nativeTheme } from "./integration";
import type { createStores } from "./stores";
import type { createAudioFiles } from "./audio-files";
import { type RPC, type Invocation, type Page, allowedLink, allowedAction, allowedRequest, canLoad, primary, pages } from "./protocol";

type Options = {
  width: number; height: number; minWidth?: number; minHeight?: number;
  x?: number; y?: number; show?: boolean; resizable?: boolean;
  minimizable?: boolean; closable?: boolean; maximizable?: boolean; backgroundColor?: string;
};
type Handler = (event: { sender: EventEmitter }, ...args: unknown[]) => unknown;

export class ControllerEvents extends EventEmitter {
  private queries = new Map<string, Handler>();
  handle(name: string, callback: Handler) { this.queries.set(name, callback); }
  query(name: string, sender: EventEmitter, args: unknown[]) {
    const handler = this.queries.get(name);
    if (!handler) throw Error("Unknown query");
    return handler({ sender }, ...args);
  }
}

export function createWindows(
  ipc: ControllerEvents, stores: ReturnType<typeof createStores>,
  audio: ReturnType<typeof createAudioFiles>, openExternal: (url: string) => void,
) {
  const windows = new Set<BrowserWindow>();
  // Bind one WebView to each wnr window. Only the home, statistics and timer
  // views share a window. Settings and confirmations have their own RPC peers.
  class BrowserWindow extends EventEmitter {
    private first?: Page;
    private page?: Page;
    private finished = false;
    private pending: Invocation[] = [];
    private didLoad?: () => void;
    private ready = false;
    private destroyed = false;
    private focusable = true;
    private waitingForTour = false;
    private minWidth = 1;
    private minHeight = 1;
    private color?: string;
    private resize?: ReturnType<typeof setTimeout>;
    private native: Window;
    closable: boolean;
    maximizable: boolean;

    webContents = Object.assign(new EventEmitter(), {
      isDestroyed: () => this.destroyed,
      send: (channel: string, ...args: unknown[]) => {
        if (this.destroyed) return;
        if (this.finished) this.rpc.send.event({ channel, args });
        else this.pending.push({ channel, args });
      },
    });

    readonly rpc = BrowserView.defineRPC<RPC>({
      maxRequestTime: 120_000,
      handlers: {
        requests: {
          start: ({ page, dark }) => {
            if (!this.first || !canLoad(this.first, page)) throw Error("Wrong window");
            this.page = page as Page;
            this.finished = false;
            nativeTheme.setDarkColors(dark);
            return stores.snapshot();
          },
          invoke: ({ channel, args }) => {
            if (!this.page || !allowedRequest(this.page, channel) || !Array.isArray(args))
              throw Error("Query unavailable in this window");
            return ipc.query(channel, this.webContents, args);
          },
          chooseSound: () => {
            if (this.page !== "preferences.html") throw Error("Settings only");
            return audio.chooseSound();
          },
          readSound: request => {
            if (this.page !== "preferences.html" && this.page !== "timer.html") return null;
            return audio.readSound(request);
          },
        },
        messages: {
          loaded: page => {
            if (page !== this.page || this.finished || this.destroyed) return;
            this.finished = true;
            if (this.color) this.rpc.send.background(this.color);
            if (!this.ready) {
              this.ready = true;
              if (this.options.show) this.show();
              this.emit("ready-to-show");
            }
            for (const event of this.pending.splice(0)) this.rpc.send.event(event);
            this.webContents.emit("did-finish-load");
            this.didLoad?.();
            this.didLoad = undefined;
          },
          update: change => {
            if (!this.page) return;
            try { stores.apply(change); }
            catch (error) { console.error("Could not save wnr settings", error); }
          },
          action: ({ channel, args }) => {
            if (!this.page || !Array.isArray(args) || !allowedAction(this.page, channel) ||
              !ipc.listenerCount(channel)) {
              console.warn("Ignored wnr action", this.page, channel);
              return;
            }
            ipc.emit(channel, { sender: this.webContents }, ...args);
          },
          zoom: factor => {
            if (Number.isFinite(factor) && factor >= 0.5 && factor <= 2) this.native.setPageZoom(factor);
          },
          dark: dark => nativeTheme.setDarkColors(dark),
          close: () => this.native.requestClose(),
          escape: () => this.webContents.emit("before-input-event", {}, { key: "Escape" }),
          external: url => { if (allowedLink(url)) openExternal(url); },
          error: error => console.error("wnr", this.page, error),
        },
      }
    });

    constructor(private options: Options) {
      super();
      const { x, y, width, height } = options;
      this.closable = options.closable !== false;
      this.maximizable = options.maximizable !== false;
      this.color = options.backgroundColor;
      this.setMinimumSize(options.minWidth ?? 1, options.minHeight ?? 1);
      this.native = new Window({
        title: "wnr", url: null, hidden: true, activate: false, spellCheck: false,
        styleMask: { Resizable: options.resizable !== false, Miniaturizable: options.minimizable !== false },
        titleBarStyle: options.resizable === false ? "hidden" : "hiddenInset",
        frame: { x, y, width, height }, rpc: this.rpc, navigationRules: '["^*"]',
      });
      windows.add(this);
      for (const event of ["focus", "blur", "move"]) this.native.on(event, () => this.emit(event));
      this.native.on("resize", () => {
        clearTimeout(this.resize);
        this.resize = setTimeout(() => {
          if (this.destroyed) return;
          const { width, height } = this.native.getSize();
          if (width < this.minWidth || height < this.minHeight) this.setSize(width, height);
          else this.emit("resized");
        }, 150);
      });
      this.native.on("will-close", (event: any) => {
        let allow = this.closable;
        this.emit("close", { preventDefault() { allow = false; } });
        if (this.isPrimary() && allow) {
          allow = false;
          queueMicrotask(() => ipc.emit("window-close-chk"));
        }
        event.response = { allow };
      });
      this.native.on("close", () => {
        clearTimeout(this.resize);
        this.destroyed = true;
        windows.delete(this);
        if (this.first === "tourguide.html") {
          for (const other of windows) if (other.waitingForTour) other.show();
        }
        this.emit("closed");
      });
    }

    loadFile(page: Page) {
      if (!pages.includes(page) || (this.first && !canLoad(this.first, page))) throw Error("Invalid page");
      if (!this.first) {
        this.first = page;
        const routes = this.isPrimary() ? primary : [page];
        this.native.webview.setNavigationRules(["^*", ...routes.flatMap(p =>
          ["views://wnr/" + p, "views://wnr/" + p + "?*"])]);
      }
      this.page = undefined;
      this.finished = false;
      this.didLoad?.();
      const completion = new Promise<void>(resolve => { this.didLoad = resolve; });
      this.native.webview.loadURL("views://wnr/" + page);
      return completion;
    }
    hasPage() { return !!this.page; }
    isPrimary() { return !!this.first && primary.includes(this.first); }
    reload() { if (this.page) this.native.webview.executeJavascript("location.reload()"); }
    isDestroyed() { return this.destroyed; }
    close() { if (!this.destroyed) this.native.requestClose(); }
    destroy() { if (!this.destroyed) this.native.close(); }
    show() {
      // The two WebViews finish in either order. GTK can raise the home
      // window over the welcome page when it paints second. Reveal home
      // only after the tour closes, without relying on a window manager.
      if (this.isPrimary() && [...windows].some(win => win.first === "tourguide.html")) {
        this.waitingForTour = true;
        return;
      }
      this.waitingForTour = false;
      if (this.focusable) this.native.show(); else this.native.showInactive();
      this.emit("show");
    }
    hide() { this.waitingForTour = false; this.native.hide(); }
    focus() { if (this.focusable && this.isVisible()) this.native.activate(); }
    moveTop() { this.focus(); }
    flashFrame(flag: boolean) { if (flag) this.focus(); }
    isVisible() { return !this.destroyed && this.native.isVisible(); }
    minimize() { this.native.minimize(); }
    restore() { this.native.unminimize(); }
    isMinimized() { return this.native.isMinimized(); }
    maximize() { if (this.maximizable) this.native.maximize(); }
    unmaximize() { this.native.unmaximize(); }
    setTitle(title: string) { this.native.setTitle(title); }
    setBackgroundColor(color: string) {
      this.color = color;
      if (this.finished) this.rpc.send.background(color);
    }
    setAlwaysOnTop(flag: boolean) { this.native.setAlwaysOnTop(flag); }
    setFocusable(flag: boolean) { this.focusable = flag; }
    setFullScreen(flag: boolean) {
      this.native.setFullScreen(flag);
      this.emit(flag ? "enter-full-screen" : "leave-full-screen");
    }
    setKiosk(flag: boolean) { this.setFullScreen(flag); }
    center() { this.native.center(); }
    getSize() { const { width, height } = this.native.getSize(); return [width, height]; }
    getBounds() { return this.native.getFrame(); }
    getContentBounds() { return this.getBounds(); }
    setSize(width: number, height: number) {
      if (Number.isFinite(width) && Number.isFinite(height))
        this.native.setSize(Math.max(this.minWidth, Math.round(width)), Math.max(this.minHeight, Math.round(height)));
    }
    setMinimumSize(width: number, height: number) { this.minWidth = width; this.minHeight = height; }
    setProgressBar(progress: number) {
      if (process.platform === "darwin") dock.setProgress(progress < 0 ? null : progress);
    }
  }
  return { BrowserWindow, windows };
}
