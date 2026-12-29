import { afterEach, beforeEach, expect, test } from "bun:test";
import { resolveObjectURL } from "node:buffer";
import {
  copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync,
  statSync, symlinkSync, truncateSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as original from "../../end-sound.js";
import { createAudioFiles } from "../src/audio-files";
import { createSounds } from "../src/sounds";

const assets = join(import.meta.dir, "../../res/sound");
const tick = join(assets, "tick.mp3");
const wave = join(assets, "only-one.wav");
const bundled = Object.fromEntries([...original.BUILT_IN_SOUNDS, "only-one"].map(name => [
  name, readFileSync(name === "only-one" ? wave : join(assets, name + ".mp3"), "base64"),
]));
const work = "custom-work-time-end-sound";
const rest = "custom-rest-time-end-sound";
let root: string;
let profile: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wnr-audio-"));
  profile = join(root, "profile");
  mkdirSync(profile);
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

function files(path?: string) {
  return createAudioFiles(profile, async () => path);
}

test("built-ins and the minute reminder use cached, byte-identical audio blobs", async () => {
  const { endSound, reminderPath } = createSounds({ chooseSound: async () => null, readSound: async () => null }, bundled);
  expect(endSound.BUILT_IN_SOUNDS).toEqual(original.BUILT_IN_SOUNDS);
  for (const name of original.BUILT_IN_SOUNDS) {
    const url = endSound.resolveSoundSource(name, [], "tick");
    expect(url).toStartWith("blob:");
    expect(endSound.builtInSoundPath(name)).toBe(url);
    const blob = resolveObjectURL(url)!;
    expect(blob.type).toBe("audio/mpeg");
    expect(Buffer.from(await blob.arrayBuffer()).equals(readFileSync(join(assets, name + ".mp3")))).toBe(true);
    URL.revokeObjectURL(url);
  }
  const reminder = reminderPath();
  expect(reminder).toStartWith("blob:");
  expect(reminderPath()).toBe(reminder);
  const blob = resolveObjectURL(reminder)!;
  expect(blob.type).toBe("audio/wav");
  expect(Buffer.from(await blob.arrayBuffer()).equals(readFileSync(wave))).toBe(true);
  URL.revokeObjectURL(reminder);
});

test("the WebView recognizes every legacy translated choice", () => {
  const { endSound } = createSounds({ chooseSound: async () => null, readSound: async () => null }, bundled);
  const locales = join(import.meta.dir, "../../locales");
  for (const file of readdirSync(locales).filter(name => name.endsWith(".json"))) {
    const label = JSON.parse(readFileSync(join(locales, file), "utf8")).custom;
    expect(endSound.isCustomSound(label)).toBe(true);
    expect(endSound.normalizeSoundChoice("\u2068" + label + "\u2069", "tick")).toBe("custom");
  }
  for (const choice of ["custom", "beep", "自定义", "", "bad.mp3", undefined]) {
    expect(endSound.normalizeSoundChoice(choice, "tick")).toBe(original.normalizeSoundChoice(choice, "tick"));
  }
});

test("only local clips from the chooser become private, deduplicated, profile-specific copies", async () => {
  expect(await files().chooseSound()).toBeNull();
  expect(readdirSync(profile)).toEqual([]);
  const source = join(root, "custom.MP3");
  copyFileSync(tick, source);
  const id = (await files(source).chooseSound())!;
  expect(id).toMatch(/^wnr-sound:[0-9a-f]{64}$/);
  expect(await files(tick).chooseSound()).toBe(id);
  rmSync(source);
  const clips = join(profile, "sounds");
  expect(readdirSync(clips)).toEqual([id.slice(10)]);
  if (process.platform !== "win32") expect(statSync(join(clips, id.slice(10))).mode & 0o777).toBe(0o600);
  expect(files().readSound({ id })).toEqual({ mime: "audio/mpeg", data: readFileSync(tick, "base64") });
  const wav = (await files(wave).chooseSound())!;
  expect(files().readSound({ id: wav })?.mime).toBe("audio/wav");
  const other = createAudioFiles(root, async () => undefined);
  expect(other.readSound({ id })).toBeNull();
  copyFileSync(wave, join(clips, id.slice(10)));
  expect(files().readSound({ id })).toBeNull();
});

test("reject remote, profile, mismatched, oversize and non-regular inputs", async () => {
  const mismatch = join(root, "wrong.wav");
  const hidden = join(profile, "private.mp3");
  const large = join(root, "large.mp3");
  const fake = join(root, "fake.mp3");
  for (const path of [mismatch, hidden, large]) copyFileSync(tick, path);
  truncateSync(large, 8 * 1024 * 1024 + 1);
  writeFileSync(fake, "This is not audio.");
  for (const path of [mismatch, hidden, large, fake, root, "../tick.mp3", "https://example.invalid/test.mp3"]) {
    await expect(files(path).chooseSound()).rejects.toThrow("Choose a local");
  }
  for (const id of ["wnr-sound:../config.json", hidden, "file://" + hidden, "wnr-sound:" + "a".repeat(65)]) {
    expect(files().readSound({ id })).toBeNull();
  }
});

test.skipIf(process.platform === "win32")("reject links in both the picker and the imported clip store", async () => {
  const link = join(root, "linked.mp3");
  symlinkSync(tick, link);
  await expect(files(link).chooseSound()).rejects.toThrow("Choose a local");
  const id = (await files(tick).chooseSound())!;
  const clips = join(profile, "sounds");
  const stored = join(clips, id.slice(10));
  rmSync(stored);
  symlinkSync(tick, stored);
  expect(files().readSound({ id })).toBeNull();
  rmSync(clips, { recursive: true });
  symlinkSync(root, clips);
  await expect(files(tick).chooseSound()).rejects.toThrow("Choose a local");
});

test("custom settings resolve only loaded IDs, including the rest-to-work fallback", async () => {
  const id = (await files(tick).chooseSound())!;
  const reads: string[] = [];
  const { endSound, refresh } = createSounds({
    chooseSound: async () => null,
    readSound: async request => {
      reads.push(request.id);
      return files().readSound(request);
    },
  }, bundled);
  const settings = new Map([[work, id], [rest, id]]);
  await Promise.all([refresh(settings), refresh(settings)]);
  expect(reads).toEqual([id]);
  const resolve = endSound.resolveSoundSource;
  const local = resolve("自定义", ["", id], "tick");
  expect(local).toStartWith("blob:");
  expect(local).not.toBe(endSound.builtInSoundPath("tick"));
  expect(resolve("beep", [id], "tick")).toBe(endSound.builtInSoundPath("beep"));
  settings.clear();
  settings.set(work, "https://example.invalid/sound.mp3");
  settings.set(rest, tick);
  await refresh(settings);
  expect(reads).toEqual([id]);
  expect(resolveObjectURL(local)).toBeUndefined();
  expect(resolve("custom", [tick, id, settings.get(work)], "piano")).toBe(endSound.builtInSoundPath("piano"));
  expect(resolve("../../arbitrary", [], "../../bad")).toBe(endSound.builtInSoundPath("tick"));
  for (const name of ["beep", "piano", "tick"]) URL.revokeObjectURL(endSound.builtInSoundPath(name));
});
