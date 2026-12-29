// One local control socket per profile. A second launch can request activation
// or one of the same two quick starts used by the shared timer policy.
import { createHash } from "node:crypto";
import { closeSync, constants, lstatSync, mkdirSync, openSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { dlopen, FFIType } from "bun:ffi";

const windows = process.platform === "win32";
const modes = new Set(["stopwatch", "countdown"]);
type Launch = (argv: string[]) => void;
type Release = () => void;

function address(directory: string) {
  const id = createHash("sha256").update(windows ? directory.toLowerCase() : directory)
    .digest("hex").slice(0, 32);
  if (windows) return { path: "\\\\.\\pipe\\wnr-" + id, folder: "" };
  // sockaddr_un has room for only 104 bytes on macOS, including the NUL.
  const folder = join("/tmp", "wnr-" + process.getuid!() + "-" + id);
  mkdirSync(folder, { mode: 0o700, recursive: true });
  const stat = lstatSync(folder);
  if (!stat.isDirectory() || stat.uid !== process.getuid!() || (stat.mode & 0o077))
    throw Error("Unsafe wnr socket directory");
  return { path: join(folder, "launch.sock"), folder };
}

// The kernel releases flock on a crash. Only the holder may unlink a socket,
// avoiding the race where two launchers both try to clean up the old endpoint.
function claimDirectory(directory: string): Release | null {
  const library = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6",
    { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } });
  try {
    const fd = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    if (library.symbols.flock(fd, 2 | 4) === 0) return () => closeSync(fd); // LOCK_EX | LOCK_NB
    closeSync(fd);
    return null;
  } finally {
    library.close();
  }
}

function accept(socket: Socket, launch: Launch) {
  socket.setTimeout(1500, () => socket.destroy());
  socket.on("error", () => socket.destroy());
  let request = "";
  socket.on("data", chunk => {
    request += chunk.toString("utf8");
    if (request.length > 16) return socket.destroy();
    if (!request.includes("\n")) return;
    socket.pause();
    const mode = request.slice(0, -1);
    if (mode !== "show" && !modes.has(mode)) return socket.destroy();
    try {
      launch(mode === "show" ? [] : ["--wnr-start=" + mode]);
      socket.end("ok\n");
    } catch (error) {
      console.error("Unable to process second launch", error);
      socket.destroy();
    }
  });
}

function forward(path: string, argv: string[]) {
  const flag = argv.find(arg => arg.startsWith("--wnr-start="));
  const mode = flag?.slice("--wnr-start=".length) ?? "";
  return new Promise<boolean>((resolve, reject) => {
    const client = createConnection(path);
    let sent = false, reply = "";
    client.setTimeout(1500, () => client.destroy());
    client.once("connect", () => {
      sent = true;
      client.write((modes.has(mode) ? mode : "show") + "\n");
    });
    client.on("data", chunk => {
      reply += chunk.toString("utf8");
      if (reply === "ok\n") resolve(true);
      if (reply.length >= 3) client.destroy();
    });
    client.once("error", () => client.destroy());
    client.once("close", () => {
      // Never replay a delivered start if the original process closed early.
      if (sent) reject(Error("wnr did not acknowledge activation"));
      else resolve(false);
    });
  });
}

export async function claimInstance(profileDir: string, argv: string[], onLaunch: Launch): Promise<Release | null> {
  mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  const directory = realpathSync(profileDir);
  for (let attempt = 0; attempt < 40; ++attempt) {
    const unlock = windows ? undefined : claimDirectory(directory);
    let path: string;
    try {
      const endpoint = address(directory);
      path = endpoint.path;
      if (unlock || windows) {
        if (unlock) {
          const stale = lstatSync(path, { throwIfNoEntry: false });
          if (stale) {
            if (!stale.isSocket() || stale.uid !== process.getuid!()) throw Error("Unsafe wnr socket path");
            unlinkSync(path);
          }
        }
        const server = createServer(socket => accept(socket, onLaunch));
        // Windows pipes have no stale path after the owning process exits.
        const listening = await new Promise<boolean>((resolve, reject) => {
          server.once("error", (e: NodeJS.ErrnoException) => {
            if (windows && e.code === "EADDRINUSE") resolve(false);
            else reject(e);
          });
          server.listen({ path, exclusive: true }, () => resolve(true));
        });
        if (listening) {
          let closed = false;
          return () => {
            if (closed) return;
            closed = true;
            try {
              server.close();
              if (endpoint.folder) {
                // Leave any unexpected entries untouched.
                try { rmdirSync(endpoint.folder); } catch { /* not empty */ }
              }
            } finally { unlock?.(); }
          };
        }
      }
    } catch (error) {
      unlock?.();
      throw error;
    }
    if (await forward(path, argv)) return null;
    await Bun.sleep(40);
  }
  throw Error("Unable to contact the existing wnr instance");
}
