import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { pages } from "./src/protocol";

process.chdir(import.meta.dir);
rmSync("out", { recursive: true, force: true });
mkdirSync("out/ui", { recursive: true });
await import("./build-session");

for (const path of [
  "loader.css", "res/fonts", "res/icons",
  "view-transition.js", "renderer.js", "theme.js", "supporter.js",
  "updater.js", "preferences-renderer.js", "preferences-items.js",
  "node_modules/bootstrap/dist/css/bootstrap.min.css"
]) {
  cpSync("../" + path, "out/ui/" + path, {
    recursive: true, filter: source => !/\.psd$/i.test(source),
  });
}
// WebKitGTK can crash on cross-document view transitions between local
// scheme pages. Keep the pages, their layout and in-page animations intact.
const styles = readFileSync("../style.css", "utf8")
  .replace(/(@view-transition\s*\{\s*navigation:\s*)auto/g, "$1none")
  .replaceAll("-webkit-app-region:", "--electrobun-app-region:");
writeFileSync("out/ui/style.css", styles);
cpSync("../locales", "out/locales", { recursive: true });

// Keep the inline scripts, document.write translations, and their parser order.
// The WebView first gets a settings snapshot over the native transport. No
// settings, filesystem paths or command-line data go into the generated markup.
const policy = "default-src 'none'; script-src 'self' views: 'unsafe-inline'; style-src 'self' views: 'unsafe-inline'; img-src 'self' views: data:; media-src 'self' views: blob:; font-src 'self' views: data:; base-uri 'none'; form-action 'none'";
const csp = '<meta http-equiv="Content-Security-Policy" content="' + policy + '">';
// GStreamer cannot decode a views: URI directly. Only pages that play an
// alert load these local clips. The player converts the selected clip to a Blob.
const soundNames: string[] = [...require("../end-sound.js").BUILT_IN_SOUNDS, "only-one"];
const clips = Object.fromEntries(soundNames.map(name => {
  const extension = name === "only-one" ? ".wav" : ".mp3";
  return [name, readFileSync("../res/sound/" + name + extension, "base64")];
}));
writeFileSync("out/ui/sounds.js", "globalThis.__WNR_AUDIO__ = " + JSON.stringify(clips) + ";");
for (const page of pages) {
  const original = readFileSync("../" + page, "utf8");
  const html = original.replace("<head>", '<head><meta charset="utf-8">' + csp +
    '<link rel="stylesheet" href="webview.css">');
  const serialized = JSON.stringify(html).replaceAll("<", "\\u003c");
  const soundScript = page === "timer.html" || page === "preferences.html" ? '<script src="sounds.js"></script>' : "";
  const bootstrap = '<!doctype html><meta charset="utf-8">' + csp +
    '<script id="source" type="application/json">' + serialized + '</script>' + soundScript + '<script src="bridge.js"></script>';
  writeFileSync("out/ui/" + page, bootstrap);
}
cpSync("src/webview.css", "out/ui/webview.css");
const build = await Bun.build({
  entrypoints: ["src/bridge.ts"], target: "browser", format: "iife",
  outdir: "out/ui", minify: true, define: { "process.platform": JSON.stringify(process.platform) },
});
if (!build.success) throw new AggregateError(build.logs);
