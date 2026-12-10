import { spawn, type ChildProcess } from "child_process";

/**
 * Starts the sf commands this server runs, so that stopping one stops all of it.
 *
 * `sf` is a launcher script that starts the CLI's node process without `exec`. A signal sent to the
 * process we started ends only the launcher: the command keeps working, and because it still holds
 * the output pipes, the call waits for it anyway (and keeps its place in the limiter). So on macOS
 * and Linux every command runs as its own process group, and stopping it signals the whole group:
 * SIGTERM, then SIGKILL two seconds later to anything still there (some sf commands catch SIGTERM).
 * Windows has no process groups, so a command there is stopped as before.
 *
 * The Electron app's main process stops the sf commands it runs itself the same way.
 */

const GROUPS = process.platform !== "win32";
/** How long a stopped command has to end before it is killed. */
const GRACE_MS = 2_000;

/** Commands started and not yet closed (closed: ended, and nothing holds their output any more). */
const running = new Set<ChildProcess>();
const pastTimeout = new WeakSet<ChildProcess>();
/** Called once nothing is running. */
const idle = new Set<() => void>();
const watched = new WeakSet<NodeJS.EventEmitter>();

export interface SfSpawnOptions {
  /** Stop the command after this many ms; `ranPastTimeout` then says so. */
  timeout: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

/** Start `sf <args>` with piped output, stopped after `options.timeout`. */
export function spawnSf(args: string[], options: SfSpawnOptions): ChildProcess {
  const child = spawn("sf", args, {
    stdio: "pipe",
    detached: GROUPS,
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(options.env ? { env: options.env } : {}),
  });
  running.add(child);
  const timer = setTimeout(() => {
    pastTimeout.add(child);
    stopSf(child);
  }, options.timeout);
  timer.unref?.();
  const settle = () => {
    clearTimeout(timer);
    running.delete(child);
    if (running.size === 0) for (const done of [...idle]) done();
  };
  child.once("close", settle);
  // A command that couldn't start has no pid, and may never close.
  child.once("error", () => {
    if (child.pid === undefined) settle();
  });
  return child;
}

/** The command ran past its timeout and was stopped for it. */
export function ranPastTimeout(child: ChildProcess): boolean {
  return pastTimeout.has(child);
}

/** Stop a command and everything it started: SIGTERM now, SIGKILL in two seconds if it's still there. */
export function stopSf(child: ChildProcess): void {
  if (!running.has(child)) return;
  if (!GROUPS || child.pid === undefined) {
    child.kill();
    return;
  }
  const pid = child.pid;
  signalGroup(pid, "SIGTERM");
  setTimeout(() => {
    if (running.has(child)) signalGroup(pid, "SIGKILL");
  }, GRACE_MS).unref?.();
}

/** Stop every running command. */
export function stopAllSf(): void {
  for (const child of [...running]) stopSf(child);
}

function killAllSf(): void {
  for (const child of [...running]) {
    if (GROUPS && child.pid !== undefined) signalGroup(child.pid, "SIGKILL");
    else child.kill("SIGKILL");
  }
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
}

/** Resolves once nothing is running, or after `ms`. */
function whenIdle(ms: number): Promise<void> {
  if (running.size === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      idle.delete(done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    idle.add(done);
  });
}

/**
 * Stop every running sf command when this process is told to end (SIGTERM, SIGINT or SIGHUP) or
 * exits. Without this a signal ends the server at once and its commands carry on without it. On a
 * signal it gives them two seconds to end, kills what's left, then ends by the same signal, as it
 * would have without the handler.
 */
export function stopSfWhenExiting(proc: NodeJS.Process = process): void {
  if (watched.has(proc)) return;
  watched.add(proc);
  proc.once("exit", () => stopAllSf());
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    proc.once(signal, () => {
      stopAllSf();
      void whenIdle(GRACE_MS).then(() => {
        killAllSf();
        // This handler is gone now, so the signal does what it does by default.
        proc.kill(proc.pid, signal);
      });
    });
  }
}
