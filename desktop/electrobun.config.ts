import { version } from "../package.json";

export default {
  app: { name: "wnr", identifier: "com.scrisstudio.wnr.electrobun", version },
  runtime: { rpcTransport: "native", exitOnLastWindowClosed: false },
  release: { updateAuthority: "none" },
  build: {
    buildFolder: "desktop-build",
    mainProcess: "bun",
    bun: { entrypoint: "src/main.ts" },
    copy: { "out/ui": "views/wnr", "out/locales": "locales",
      ...(process.platform === "linux" ? { "out/session": "session" } : {}) },
    linux: { bundleCEF: false, icon: "../res/icons/wnrIcon.png" },
    mac: { bundleCEF: false },
    win: { bundleCEF: false, icon: "../res/icons/iconWin.ico" }
  }
};
