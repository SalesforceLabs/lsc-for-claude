import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "child_process";
import { EventEmitter } from "events";
import fs from "fs";
import os from "os";
import path from "path";
import { downloadToFile, execSfCommand } from "../../../src/salesforce/cli.js";
import { spawnSf, stopAllSf, stopSfWhenExiting } from "../../../src/salesforce/sf-process.js";

// A fake `sf` laid out like the real one: /usr/local/bin/sf is a bash launcher that runs the
// next script without `exec`, so killing the process the server started leaves the one doing the
// work. The inner script writes its pid to a file so the tests can see whether it is still running.
const posix = process.platform !== "win32";
let dir = "";
let pidFile = "";
const saved: Record<string, string | undefined> = {};

const OUTER = `#!/bin/bash
"$(dirname "$0")/sf-inner" "$@"
`;
// Its pid is written once it is ready, so a test that waits for the pid never stops it too early.
const INNER = `#!/bin/bash
[ "$1" = stubborn ] && trap '' TERM
echo $$ >> "$SF_FAKE_PIDS"
case "$1" in
  echo) echo "out:$2"; exit 0 ;;
  json) echo '{"status":0,"result":{"ok":true}}'; exit 0 ;;
  sleep|api) exec sleep 30 ;;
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

function setEnv(name: string, value: string) {
  if (!(name in saved)) saved[name] = process.env[name];
  process.env[name] = value;
}

beforeAll(() => {
  if (!posix) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "lsc-fake-sf-"));
  pidFile = path.join(dir, "pids");
  fs.writeFileSync(path.join(dir, "sf"), OUTER, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "sf-inner"), INNER, { mode: 0o755 });
  setEnv("PATH", `${dir}${path.delimiter}${process.env.PATH}`);
  setEnv("SF_FAKE_PIDS", pidFile);
  // The direct REST path would answer instead of the CLI.
  setEnv("LSC_SF_DIRECT", "0");
  // macOS checks a new script the first time it runs, which can outlast the short timeouts below.
  execFileSync(path.join(dir, "sf"), ["echo", "warm"]);
  fs.rmSync(pidFile);
});

afterAll(() => {
  if (!posix) return;
  stopAllSf();
  for (const pid of pids()) if (alive(pid)) process.kill(pid, "SIGKILL");
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!posix)("sf commands the server runs", () => {
  it("still returns a command's JSON result", async () => {
    await expect(execSfCommand("json")).resolves.toMatchObject({ success: true, data: { ok: true } });
  });

  it("stops all of a command that runs past its timeout, and answers at once", async () => {
    const before = pids().length;
    const started = Date.now();
    const call = execSfCommand("sleep", [], { timeout: 500 });
    const pid = await nextPid(before);
    const result = await call;
    expect(result).toMatchObject({ success: false, timedOut: true });
    expect(result.error).toMatch(/didn't answer within 1s/);
    // Before, the call waited for the inner process, which holds the output pipes, to end on its own.
    expect(Date.now() - started).toBeLessThan(2_500);
    expect(await until(() => !alive(pid), 1000)).toBe(true);
  });

  it("kills a command that ignores SIGTERM two seconds later", async () => {
    const before = pids().length;
    const started = Date.now();
    const call = execSfCommand("stubborn", [], { timeout: 300 });
    const pid = await nextPid(before);
    await expect(call).resolves.toMatchObject({ success: false, timedOut: true });
    expect(Date.now() - started).toBeLessThan(3_500);
    expect(await until(() => !alive(pid), 1000)).toBe(true);
  });

  it("stops a download that runs past its timeout", async () => {
    const before = pids().length;
    const call = downloadToFile("/services/data/v67.0/x", path.join(dir, "out.bin"), "fake-org", 500);
    const pid = await nextPid(before);
    await expect(call).resolves.toMatchObject({ success: false, timedOut: true });
    expect(await until(() => !alive(pid), 1000)).toBe(true);
  });

  it("stops every running command at once", async () => {
    const before = pids().length;
    const child = spawnSf(["sleep"], { timeout: 60_000 });
    const closed = new Promise((resolve) => child.once("close", resolve));
    const pid = await nextPid(before);
    stopAllSf();
    await closed;
    expect(await until(() => !alive(pid), 1000)).toBe(true);
  });

  it("stops the running commands when the server is told to end, then ends by the same signal", async () => {
    const proc = Object.assign(new EventEmitter(), { pid: 4242, kill: vi.fn() });
    stopSfWhenExiting(proc as unknown as NodeJS.Process);
    const before = pids().length;
    spawnSf(["sleep"], { timeout: 60_000 });
    const pid = await nextPid(before);
    proc.emit("SIGTERM");
    expect(await until(() => !alive(pid), 2_500)).toBe(true);
    await until(() => proc.kill.mock.calls.length > 0, 1000);
    expect(proc.kill).toHaveBeenCalledWith(4242, "SIGTERM");
    // Only the first signal is handled; the second does what it does by default.
    expect(proc.listenerCount("SIGTERM")).toBe(0);
  });
});
