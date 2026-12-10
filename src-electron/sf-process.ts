/**
 * Running the sf CLI so that stopping it stops all of it.
 *
 * `sf` is a launcher script that starts another script, which starts node, without `exec`. So
 * killing the process Roz started (what execFile's `timeout` and `child.kill()` do) ends only the
 * launcher; the node process doing the work keeps running on its own (a full `sf org list` that
 * timed out ran on for most of a minute). On macOS and Linux each sf command here therefore runs
 * as its own process group, and stopping it signals the whole group: SIGTERM, then SIGKILL for
 * whatever is left after a short grace. Windows has no process groups, so there it is stopped
 * as before.
 *
 * Every sf command Roz's main process runs goes through here, so quitting Roz (`stopAllSf`) can
 * stop the ones still running. Once Roz is quitting, nothing new starts and nothing more answers.
 */
import { spawn, type ChildProcess, type StdioOptions } from "child_process";

/** How long a stopped command has to end before it is killed. */
const GRACE_MS = 2_000;
/** What execFile keeps of each stream by default. */
const MAX_BUFFER = 1024 * 1024;
const groups = process.platform !== "win32";

const running = new Set<ChildProcess>();
const stopped = new WeakSet<ChildProcess>();
let quitting = false;

export interface SfError extends Error {
  code?: number | string | null;
  signal?: NodeJS.Signals | null;
  /** True when Roz stopped it: it ran past its time, printed too much, or was stopped. */
  killed?: boolean;
  cmd?: string;
}

export type SfCallback = (error: SfError | null, stdout: string, stderr: string) => void;

function start(args: string[], stdio: StdioOptions): ChildProcess {
  const child = spawn("sf", args, { stdio, detached: groups });
  running.add(child);
  const gone = () => running.delete(child);
  child.once("close", gone);
  child.once("error", gone);
  return child;
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
}

/** Stop a running sf command and everything it started. */
export function stopSf(child: ChildProcess): void {
  if (stopped.has(child)) return;
  stopped.add(child);
  if (!groups || child.pid === undefined) {
    child.kill();
    return;
  }
  const pid = child.pid;
  signalGroup(pid, "SIGTERM");
  // Until it closes, something in the group still holds its output open.
  const kill = setTimeout(() => {
    if (running.has(child)) signalGroup(pid, "SIGKILL");
  }, GRACE_MS);
  kill.unref();
  child.once("close", () => clearTimeout(kill));
}

/** Whether `stopSf` (or quitting) stopped this command. */
export function wasStopped(child: ChildProcess): boolean {
  return stopped.has(child);
}

/**
 * `execFile("sf", args, { timeout }, callback)`, with the same output and errors, except that a
 * command that runs past `timeout` is stopped with everything it started. Never answers once Roz
 * is quitting.
 */
export function execSf(args: string[], options: { timeout: number }, callback: SfCallback): void {
  if (quitting) return;
  const child = start(args, "pipe");
  const cmd = ["sf", ...args].join(" ");
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  const size = { stdout: 0, stderr: 0 };
  let overflow: "stdout" | "stderr" | undefined;
  const collect = (name: "stdout" | "stderr", into: Buffer[]) => (chunk: Buffer) => {
    if (overflow) return;
    size[name] += chunk.length;
    if (size[name] > MAX_BUFFER) {
      overflow = name;
      stopSf(child);
      return;
    }
    into.push(chunk);
  };
  child.stdout?.on("data", collect("stdout", out));
  child.stderr?.on("data", collect("stderr", err));

  const timer = options.timeout > 0 ? setTimeout(() => stopSf(child), options.timeout) : undefined;
  let done = false;
  const finish = (error: SfError | null) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    if (quitting) return;
    callback(error, Buffer.concat(out).toString("utf8"), Buffer.concat(err).toString("utf8"));
  };
  child.once("error", (error) => finish(error));
  child.once("close", (code, signal) => {
    if (code === 0 && !signal && !overflow) {
      finish(null);
      return;
    }
    const error: SfError = overflow
      ? new RangeError(`${overflow} maxBuffer length exceeded`)
      : new Error(`Command failed: ${cmd}\n${Buffer.concat(err).toString("utf8")}`);
    error.code = code;
    error.signal = signal;
    error.killed = stopped.has(child);
    error.cmd = cmd;
    finish(error);
  });
}

/**
 * `spawn("sf", args, { stdio })` as its own process group, for `stopSf`. Throws once Roz is
 * quitting. Pipe at least one stream: `stopSf` kills what's left only while its output is open.
 */
export function spawnSf(args: string[], stdio: StdioOptions): ChildProcess {
  if (quitting) throw new Error("Roz is quitting.");
  return start(args, stdio);
}

/** Stop every sf command still running; nothing new starts after. For quitting Roz. */
export function stopAllSf(): void {
  quitting = true;
  for (const child of running) stopSf(child);
}
