import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile, execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import {
  execSf,
  spawnSf,
  stopAllSf,
  stopSf,
  wasStopped,
} from "../../../src-electron/sf-process.js";

// A fake `sf` laid out like the real one: /usr/local/bin/sf is a bash launcher that runs the
// next script without `exec`, so killing the process Roz started leaves the one doing the work.
// The inner script writes its pid to a file so the tests can see whether it is still running.
const posix = process.platform !== "win32";
let dir = "";
let pidFile = "";
let savedPath: string | undefined;

const OUTER = `#!/bin/bash
"$(dirname "$0")/sf-inner" "$@"
`;
// Its pid is written once it is ready, so a test that waits for the pid never stops it too early.
const INNER = `#!/bin/bash
[ "$1" = stubborn ] && trap '' TERM
echo $$ >> "$SF_FAKE_PIDS"
case "$1" in
  echo) echo "out:$2"; exit 0 ;;
  fail) echo "bad" >&2; exit 3 ;;
  sleep) exec sleep 30 ;;
  stubborn) while true; do sleep 0.1; done ;;
esac
`;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(test: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (test()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return test();
}

function pids(): number[] {
  if (!fs.existsSync(pidFile)) return [];
  return fs.readFileSync(pidFile, "utf8").split("\n").filter(Boolean).map(Number);
}

/** The pid the next fake sf writes, once it has started. */
async function nextPid(before: number): Promise<number> {
  await until(() => pids().length > before, 3000);
  const pid = pids()[before];
  if (pid === undefined) throw new Error("The fake sf never started.");
  return pid;
}

beforeAll(() => {
  if (!posix) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "roz-fake-sf-"));
  pidFile = path.join(dir, "pids");
  fs.writeFileSync(path.join(dir, "sf"), OUTER, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "sf-inner"), INNER, { mode: 0o755 });
  savedPath = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
  process.env.SF_FAKE_PIDS = pidFile;
  // macOS checks a new script the first time it runs, which can outlast the short timeouts below.
  execFileSync(path.join(dir, "sf"), ["echo", "warm"]);
  fs.rmSync(pidFile);
});

afterAll(() => {
  if (!posix) return;
  for (const pid of pids()) if (alive(pid)) process.kill(pid, "SIGKILL");
  process.env.PATH = savedPath;
  delete process.env.SF_FAKE_PIDS;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!posix)("sf process tree", () => {
  it("the fake sf leaks like the real one when only the launcher is killed", async () => {
    const before = pids().length;
    const child = execFile("sf", ["sleep"], () => {});
    const closed = new Promise<void>((resolve) => child.on("exit", () => resolve()));
    const inner = await nextPid(before);
    child.kill();
    await closed;
    await new Promise((r) => setTimeout(r, 300));
    expect(alive(inner)).toBe(true);
    process.kill(inner, "SIGKILL");
  });

  it("returns what sf printed", async () => {
    const result = await new Promise<{ error: Error | null; stdout: string }>((resolve) =>
      execSf(["echo", "hi"], { timeout: 5000 }, (error, stdout) => resolve({ error, stdout }))
    );
    expect(result.error).toBeNull();
    expect(result.stdout).toBe("out:hi\n");
  });

  it("reports a failed command the way execFile does", async () => {
    const error = await new Promise<(Error & { code?: unknown }) | null>((resolve) =>
      execSf(["fail"], { timeout: 5000 }, (e) => resolve(e))
    );
    expect(error?.message).toBe("Command failed: sf fail\nbad\n");
    expect(error?.code).toBe(3);
  });

  it("stops every process of a command that runs past its time", async () => {
    const before = pids().length;
    const error = await new Promise<(Error & { killed?: boolean }) | null>((resolve) =>
      execSf(["sleep"], { timeout: 1500 }, (e) => resolve(e))
    );
    expect(error?.killed).toBe(true);
    const inner = await nextPid(before);
    expect(await until(() => !alive(inner), 3000)).toBe(true);
  });

  it("kills a process that ignores SIGTERM after a short grace", async () => {
    const before = pids().length;
    const child = spawnSf(["stubborn"], ["ignore", "pipe", "ignore"]);
    const closed = new Promise<void>((resolve) => child.on("close", () => resolve()));
    const inner = await nextPid(before);
    stopSf(child);
    await new Promise((r) => setTimeout(r, 900));
    expect(alive(inner)).toBe(true);
    expect(await until(() => !alive(inner), 4000)).toBe(true);
    await closed;
  });

  it("stopSf stops a spawned command and remembers it", async () => {
    const before = pids().length;
    const child = spawnSf(["sleep"], ["ignore", "pipe", "ignore"]);
    const closed = new Promise<void>((resolve) => child.on("close", () => resolve()));
    const inner = await nextPid(before);
    expect(wasStopped(child)).toBe(false);
    stopSf(child);
    expect(wasStopped(child)).toBe(true);
    await closed;
    expect(await until(() => !alive(inner), 3000)).toBe(true);
  });

  // Last: once Roz is quitting, nothing new starts.
  it("stopAllSf stops everything running and starts nothing after", async () => {
    const before = pids().length;
    let answered = false;
    execSf(["sleep"], { timeout: 60_000 }, () => (answered = true));
    const child = spawnSf(["sleep"], ["ignore", "pipe", "ignore"]);
    const closed = new Promise<void>((resolve) => child.on("close", () => resolve()));
    await until(() => pids().length >= before + 2, 3000);
    const started = pids().slice(before);
    expect(started).toHaveLength(2);
    stopAllSf();
    await closed;
    for (const pid of started) expect(await until(() => !alive(pid), 3000)).toBe(true);
    expect(answered).toBe(false);

    const count = pids().length;
    execSf(["echo", "late"], { timeout: 5000 }, () => (answered = true));
    expect(() => spawnSf(["sleep"], ["ignore", "pipe", "ignore"])).toThrow();
    await new Promise((r) => setTimeout(r, 500));
    expect(pids().length).toBe(count);
    expect(answered).toBe(false);
  });
});
