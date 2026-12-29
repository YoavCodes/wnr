import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync,
  realpathSync, writeFileSync,
} from "node:fs";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import { createHash } from "node:crypto";

// Small notification clips are sent through JSON RPC. Bound the cost before
// allocating a buffer or encoding an attachment.
const limit = 8 * 1024 * 1024;
const invalid = "Choose a local MP3, WAV, OGG, FLAC or M4A file up to 8 MiB.";

function readClip(path: string) {
  if (!lstatSync(path).isFile()) throw new Error(invalid);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.size < 12 || file.size > limit) throw new Error(invalid);
    const bytes = Buffer.alloc(file.size);
    let offset = 0;
    while (offset < file.size) {
      const count = readSync(fd, bytes, offset, file.size - offset, null);
      if (!count) throw new Error(invalid);
      offset += count;
    }
    return bytes;
  } finally { closeSync(fd); }
}

// Check the container as well as the picker extension. The system WebView
// handles decoding and determines which codecs are available on this OS.
function identify(bytes: Buffer) {
  const magic = bytes.toString("latin1", 0, 12);
  if (magic.startsWith("RIFF") && magic.endsWith("WAVE")) return [".wav", "audio/wav"] as const;
  if (magic.startsWith("OggS")) return [".ogg", "audio/ogg"] as const;
  if (magic.startsWith("fLaC")) return [".flac", "audio/flac"] as const;
  if (magic.slice(4, 8) === "ftyp") return [".m4a", "audio/mp4"] as const;
  if (magic.startsWith("ID3") || (bytes[0] === 0xff && (bytes[1]! & 0xe6) === 0xe2)) {
    return [".mp3", "audio/mpeg"] as const;
  }
  throw new Error(invalid);
}

function digest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function createAudioFiles(directory: string, choosePath: () => Promise<string | undefined>) {
  const clips = join(directory, "sounds");
  function clipPath(hash: string) {
    if (!lstatSync(directory).isDirectory() || !lstatSync(clips).isDirectory()) throw new Error(invalid);
    return join(clips, hash);
  }

  // The sole source of filesystem paths is the native picker. Store a private,
  // deduplicated copy so a settings backup never grants access to a local path.
  async function chooseSound() {
    try {
      const path = await choosePath();
      if (!path) return null;
      if (!isAbsolute(path) || /^[/\\]{2}/.test(path) || !lstatSync(path).isFile()) throw new Error(invalid);
      const source = realpathSync(path);
      const fromProfile = relative(realpathSync(directory), source);
      if (!isAbsolute(fromProfile) && !fromProfile.startsWith(".." + sep)) throw new Error(invalid);
      const bytes = readClip(source);
      if (extname(source).toLowerCase() !== identify(bytes)[0]) throw new Error(invalid);
      const hash = digest(bytes);
      if (!lstatSync(clips, { throwIfNoEntry: false })) mkdirSync(clips, { mode: 0o700 });
      const target = clipPath(hash);
      if (lstatSync(target, { throwIfNoEntry: false })) {
        if (digest(readClip(target)) !== hash) throw new Error(invalid);
      } else {
        writeFileSync(target, bytes, { flag: "wx", mode: 0o600 });
      }
      return "wnr-sound:" + hash;
    } catch { throw new Error(invalid); }
  }

  function readSound(request: { id: string }) {
    const id = request?.id;
    if (typeof id !== "string" || !/^wnr-sound:[a-f0-9]{64}$/.test(id)) return null;
    try {
      const hash = id.slice("wnr-sound:".length);
      const bytes = readClip(clipPath(hash));
      if (digest(bytes) !== hash) return null;
      return { mime: identify(bytes)[1], data: bytes.toString("base64") };
    } catch { return null; }
  }
  return { chooseSound, readSound };
}
