# wnr on Electrobun

This target runs the original wnr pages and timer controller with Bun and the system WebView. The Electron entry point is now `electron.js`. Existing Electron build commands still work from the root and exclude this directory.

## Build and test

The Linux ARM64 build uses Node 24, Yarn Classic 1.22.22, Bun 1.3.13 and Electrobun 2.0.8. Install a C compiler, pkg-config and GLib/GIO development files for the session helper. The desktop needs GTK 3, WebKitGTK 4.1 and the GStreamer plugins for the alert formats you use. A tray requires an AppIndicator host. The first Electrobun build downloads the platform SDK and runtime.

From a clean checkout run

```sh
yarn install --frozen-lockfile --production --ignore-scripts
npm test
cd desktop
bun install --frozen-lockfile --ignore-scripts
bun run stage
bun test tests
# Linux only, with python3-dbus and python3-gi
python3 tests/session.py
bun run pack
```

This production dependency install is sufficient for the WebView build. Use the normal root development install in a separate checkout for Electron. Use `bun run dev` from this directory for interactive work. To try the unsigned stable Linux ARM64 archive from this directory run

```sh
mkdir -p desktop-build/unpacked
tar --zstd -xf artifacts/stable-linux-arm64-wnr.tar.zst -C desktop-build/unpacked
desktop-build/unpacked/wnr/bin/launcher
```

## Implementation

- The hosts inject platform services into `../main.js`. It owns session policy, exit handling, shortcuts, menus, statistics, WebDAV and the auxiliary windows. The Linux GIO helper handles session events and sleep inhibition.
- `stage.ts` bundles the dependencies used by the original scripts. Each page obtains a settings snapshot before its inline scripts and translated text run. Only bundled pages may navigate inside the window. The timer, home and statistics share the main window. Confirmation dialogs and settings have separate RPC permissions.
- A fresh app profile under Electrobun's user data directory keeps Electron files untouched. Settings are saved as JSON with atomic replacements. A local socket forwards activation and the two supported quick starts to the running instance. WebDAV uses a separate system credential service via Bun.secrets. Re-enter credentials in Settings. Ordinary renderer snapshots exclude the account. Use a disposable remote directory when testing synchronization.
- File selection imports a copy of a local MP3, WAV, OGG, FLAC or M4A alert up to 8 MiB. The profile keeps the copy even if a setting is reset. Settings backups contain IDs and omit the audio bytes. A missing clip falls back to the built-in alert. Actual playback depends on the OS codecs and autoplay policy.

## Checks before wider use

Try a short work and break session with focus options off first. Pause, resume and skip. Check stopwatch controls in mini mode, statistics, the first day of the week, preferences, dialogs and restart. Verify notifications, hotkeys, tray restoration, sound, lock and suspend behaviour in a disposable desktop session before relying on them. The original optional force-lock feature can lock the desktop. Strict focus uses fullscreen and foreground handling, with no guarantee of OS-level kiosk restrictions or recovery after a WebView crash.

Linux ARM64 was exercised with X11. Cross-document fades are disabled to avoid a WebKitGTK navigation crash. Linux uses native text context menus and displays timer status in the indicator menu. Login registration and Dock hiding are unavailable. Windows taskbar overlays, thumbnail buttons and jump lists, Mac Touch Bar actions and Electron portable-mode storage are outside this target. Native session monitoring is Linux-specific. Other platforms and multi-display operation need testing. Update links refer to upstream wnr releases. This build has no release feed or automatic installer updates.
