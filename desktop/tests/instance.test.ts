import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync,
  rmdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { claimInstance } from "../src/instance";

let profile: string;
let stops: (() => void)[];
beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), "wnr-instance-test-"));
  stops = [];
});
afterEach(() => {
  for (const stop of stops) stop();
  rmSync(profile, { recursive: true, force: true });
});

async function claim(path: string, args: string[], calls: string[][]) {
  const stop = await claimInstance(path, args, argv => { calls.push(argv); });
  if (stop) stops.push(stop);
  return stop;
}

test("second launches relay only known quick starts and activation", async () => {
  const calls: string[][] = [];
  const path = join(profile, "deep".repeat(30));
  const first = await claim(path, [], calls);
  expect(first).toBeFunction();
  expect(await claim(path, ["wnr", "--wnr-start=countdown", "private"], calls)).toBeNull();
  expect(await claim(path, ["--wnr-start=stopwatch"], calls)).toBeNull();
  expect(await claim(path, ["--wnr-start=bad", "--wnr-start=countdown"], calls)).toBeNull();
  expect(await claim(path, [], calls)).toBeNull();
  expect(calls).toEqual([["--wnr-start=countdown"], ["--wnr-start=stopwatch"], [], []]);
  first!();
  first!();
  expect(await claim(path, [], calls)).toBeFunction();
});

test("simultaneous launches select one owner per profile", async () => {
  const calls: string[][] = [];
  const results = await Promise.all(Array.from({ length: 5 }, () => claim(profile, [], calls)));
  expect(results.filter(Boolean)).toHaveLength(1);
  expect(calls).toHaveLength(4);
  expect(await claim(join(profile, "other"), [], calls)).toBeFunction();
});

const unix = test.skipIf(process.platform === "win32");

function endpoint() {
  const id = createHash("sha256").update(realpathSync(profile)).digest("hex").slice(0, 32);
  const folder = join("/tmp", "wnr-" + process.getuid!() + "-" + id);
  return { folder, socket: join(folder, "launch.sock") };
}

unix("profile aliases target the same listener", async () => {
  const calls: string[][] = [];
  const alias = join(profile, "alias");
  symlinkSync(profile, alias);
  expect(await claim(profile, [], calls)).toBeFunction();
  expect(await claim(alias, [], calls)).toBeNull();
  expect(calls).toEqual([[]]);
});

unix("the holder never removes an unexpected file at the socket address", async () => {
  const { folder, socket } = endpoint();
  mkdirSync(folder, { mode: 0o700 });
  try {
    writeFileSync(socket, "untouched", { flag: "wx" });
    await expect(claim(profile, [], [])).rejects.toThrow("Unsafe wnr socket path");
    expect(readFileSync(socket, "utf8")).toBe("untouched");
    unlinkSync(socket);
  } finally { rmdirSync(folder); }
  expect(await claim(profile, [], [])).toBeFunction();
});

unix("a crashed owner releases its kernel lock and the next launcher retires its stale socket", async () => {
  const { socket } = endpoint();
  const module = JSON.stringify(join(import.meta.dir, "../src/instance.ts"));
  const program = `
    import { claimInstance } from ${module};
    import { writeFileSync } from "node:fs";
    const dir = process.env.HOME;
    await claimInstance(dir, [], argv => writeFileSync(dir + "/activation", JSON.stringify(argv)));
    console.log("ready");
    setInterval(() => {}, 1000);
  `;
  const owner = Bun.spawn([process.execPath, "-e", program], {
    cwd: profile, env: { HOME: profile }, stdin: "ignore", stderr: "inherit", stdout: "pipe",
  });
  try {
    const reader = owner.stdout.getReader();
    expect(new TextDecoder().decode((await reader.read()).value).trim()).toBe("ready");
    expect(await claim(profile, ["--wnr-start=stopwatch"], [])).toBeNull();
    const message = join(profile, "activation");
    expect(JSON.parse(readFileSync(message, "utf8"))).toEqual(["--wnr-start=stopwatch"]);
  } finally {
    owner.kill("SIGKILL");
    await owner.exited;
  }
  expect(lstatSync(socket).isSocket()).toBe(true);
  expect(await claim(profile, [], [])).toBeFunction();
});
