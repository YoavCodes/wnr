// Linux desktop sessions and sleep inhibition use GIO, with no shell or JS addon.
import { mkdirSync } from "node:fs";

if (process.platform === "linux") {
  mkdirSync("out", { recursive: true });
  const flags = Bun.spawnSync(["pkg-config", "--cflags", "--libs", "gio-2.0"]);
  if (!flags.success) throw new Error("Install the GLib/GIO development headers and pkg-config.");
  const build = Bun.spawnSync([
    process.env.CC || "cc", "-Wall", "-Wextra", "-O2", "src/session.c", "-o", "out/session",
    ...flags.stdout.toString().trim().split(/\s+/),
  ], { stderr: "inherit" });
  if (!build.success) throw new Error("Could not build the wnr session helper.");
}
