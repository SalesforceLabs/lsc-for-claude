import { randomUUID } from "crypto";
import type Database from "better-sqlite3";

/**
 * Guided setup runs: a setup skill run against one org, an Act at a time, by Roz's model.
 *
 * The skill keeps its own record of a run in its run folder (`runDir`): which steps are done, the
 * answers and the resume point. This store keeps only what those files can't do safely:
 *
 * - **Runs** — which org, which copy of the skill (folder and git commit), the run folder, status and
 *   the current Act, with at most one live run per org.
 * - **Writes** — a row saved *before* each write to the org is sent, settled once the write is read
 *   back. A write still pending when Roz closed may or may not have reached the org, so after a restart
 *   it is `unknown`: whatever resumes the run must read the org before repeating it.
 *
 * Takes the database handle (the app passes the history database, tests an in-memory one).
 */

/** `running` and `waiting` (on an answer or a human step) have a live session; the others don't. */
export type SetupRunStatus = "running" | "waiting" | "stopped" | "done" | "failed";

/**
 * `pending` until the write is read back. `confirmed`: the org has what was sent. `failed`: the org
 * refused it. `not_applied`: found unchanged after an unclear outcome, so it can be sent again.
 * `unknown`: the outcome couldn't be told (Roz closed, or the connection was lost mid-call).
 */
export type SetupWriteState = "pending" | "confirmed" | "failed" | "not_applied" | "unknown";

export type SetupWriteMethod = "POST" | "PUT" | "PATCH";

export interface SetupRun {
  id: string;
  /** The connection's username, lowercased (several aliases can share one login). */
  org: string;
  skillDir: string;
  /** The skill folder's git commit when the run started or last resumed; null when it isn't a git checkout. */
  skillCommit: string | null;
  /** The folder had uncommitted edits at that point. */
  skillDirty: boolean;
  /** Where the skill keeps its run files. */
  runDir: string;
  status: SetupRunStatus;
  /** The Act being run, as the skill names it ("0", "8"); null before the first. */
  act: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SetupWrite {
  id: string;
  runId: string;
  act: string;
  /** The skill's step ("7.18"). */
  step: string;
  method: SetupWriteMethod;
  /** The request path (no host). */
  path: string;
  /** What is being changed, in words ("Quote record type"). */
  target: string;
  /** The request body as sent (JSON text). */
  body: string | null;
  /** The target as read before the write (JSON text); null when it didn't exist or wasn't read. */
  before: string | null;
  state: SetupWriteState;
  /** The target as read back after the write (JSON text). */
  readback: string | null;
  error: string | null;
  createdAt: string;
  settledAt: string | null;
}

export interface NewSetupRun {
  org: string;
  skillDir: string;
  skillCommit: string | null;
  skillDirty: boolean;
  runDir: string;
  act?: string | null;
}

export interface NewSetupWrite {
  act: string;
  step: string;
  method: SetupWriteMethod;
  path: string;
  target: string;
  body?: string | null;
  before?: string | null;
}

export type SetupRunPatch = Partial<Pick<SetupRun, "status" | "act" | "error" | "skillCommit" | "skillDirty">>;

export interface SetupRunStore {
  /** Start a run (status `running`); throws `SetupRunBusyError` when the org already has a live run. */
  create(input: NewSetupRun, now?: Date): SetupRun;
  get(id: string): SetupRun | null;
  /** The org's runs, newest first. */
  list(org: string): SetupRun[];
  /** The org's live run (`running` or `waiting`), if any. */
  live(org: string): SetupRun | null;
  /** Change a run; making it live again throws `SetupRunBusyError` when another run of the org is live. */
  update(id: string, patch: SetupRunPatch, now?: Date): SetupRun;
  /** Save a write as `pending` — call before sending it. Only a `running` run makes changes. */
  beginWrite(runId: string, write: NewSetupWrite, now?: Date): SetupWrite;
  /** Record a write's outcome; only a `pending` or `unknown` write can be settled. */
  settleWrite(id: string, state: Exclude<SetupWriteState, "pending">, detail?: { readback?: string | null; error?: string | null }, now?: Date): SetupWrite;
  /** A run's writes in the order they were made. */
  writes(runId: string): SetupWrite[];
  /** A run's writes whose outcome isn't known yet (`pending` or `unknown`). */
  unsettled(runId: string): SetupWrite[];
  /**
   * After a restart nothing is running: live runs become `stopped` and pending writes `unknown`.
   * Returns how many of each changed.
   */
  recoverInterrupted(now?: Date): { runs: number; writes: number };
}

export class SetupRunBusyError extends Error {
  constructor(readonly org: string, readonly runId: string) {
    super(`A guided setup run is already going in ${org}`);
    this.name = "SetupRunBusyError";
  }
}

export const INTERRUPTED_RUN = "Roz was closed during this run";
export const INTERRUPTED_WRITE = "Roz was closed before this change was read back; check the org before making it again";

const LIVE: readonly SetupRunStatus[] = ["running", "waiting"];
const SETTLEABLE: readonly SetupWriteState[] = ["pending", "unknown"];

export function ensureSetupTables(d: Database.Database): void {
  d.exec(`
    CREATE TABLE IF NOT EXISTS setup_runs (
      id TEXT PRIMARY KEY,
      org TEXT NOT NULL,
      skill_dir TEXT NOT NULL,
      skill_commit TEXT,
      skill_dirty INTEGER NOT NULL,
      run_dir TEXT NOT NULL,
      status TEXT NOT NULL,
      act TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_setup_runs_org ON setup_runs(org, created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_setup_runs_live ON setup_runs(org) WHERE status IN ('running', 'waiting');
    CREATE TABLE IF NOT EXISTS setup_writes (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES setup_runs(id),
      seq INTEGER NOT NULL,
      act TEXT NOT NULL,
      step TEXT NOT NULL,
      method TEXT NOT NULL,
      path TEXT NOT NULL,
      target TEXT NOT NULL,
      body TEXT,
      before TEXT,
      state TEXT NOT NULL,
      readback TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      settled_at TEXT,
      UNIQUE (run_id, seq)
    );
    CREATE INDEX IF NOT EXISTS idx_setup_writes_state ON setup_writes(state);
  `);
}

interface RunRow {
  id: string;
  org: string;
  skill_dir: string;
  skill_commit: string | null;
  skill_dirty: number;
  run_dir: string;
  status: SetupRunStatus;
  act: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

interface WriteRow {
  id: string;
  run_id: string;
  act: string;
  step: string;
  method: SetupWriteMethod;
  path: string;
  target: string;
  body: string | null;
  before: string | null;
  state: SetupWriteState;
  readback: string | null;
  error: string | null;
  created_at: string;
  settled_at: string | null;
}

const toRun = (r: RunRow): SetupRun => ({
  id: r.id,
  org: r.org,
  skillDir: r.skill_dir,
  skillCommit: r.skill_commit,
  skillDirty: r.skill_dirty === 1,
  runDir: r.run_dir,
  status: r.status,
  act: r.act,
  error: r.error,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toWrite = (r: WriteRow): SetupWrite => ({
  id: r.id,
  runId: r.run_id,
  act: r.act,
  step: r.step,
  method: r.method,
  path: r.path,
  target: r.target,
  body: r.body,
  before: r.before,
  state: r.state,
  readback: r.readback,
  error: r.error,
  createdAt: r.created_at,
  settledAt: r.settled_at,
});

const WRITE_COLUMNS = "id, run_id, act, step, method, path, target, body, before, state, readback, error, created_at, settled_at";
const METHODS: readonly SetupWriteMethod[] = ["POST", "PUT", "PATCH"];

export function createSetupRunStore(d: Database.Database): SetupRunStore {
  ensureSetupTables(d);
  const getRun = (id: string) => {
    const row = d.prepare("SELECT * FROM setup_runs WHERE id = ?").get(id) as RunRow | undefined;
    return row ? toRun(row) : null;
  };
  const getWrite = (id: string) => {
    const row = d.prepare(`SELECT ${WRITE_COLUMNS} FROM setup_writes WHERE id = ?`).get(id) as WriteRow | undefined;
    return row ? toWrite(row) : null;
  };
  const liveRun = (org: string) => {
    const row = d.prepare("SELECT * FROM setup_runs WHERE org = ? AND status IN ('running', 'waiting')").get(org.toLowerCase()) as RunRow | undefined;
    return row ? toRun(row) : null;
  };
  /** Turn the live-run index's refusal into a `SetupRunBusyError` naming the run that holds the org. */
  const busy = (org: string, e: unknown): never => {
    const holder = liveRun(org);
    if (holder && (e as { code?: string }).code === "SQLITE_CONSTRAINT_UNIQUE") throw new SetupRunBusyError(org.toLowerCase(), holder.id);
    throw e;
  };

  return {
    create(input, now = new Date()) {
      const id = randomUUID();
      const at = now.toISOString();
      const org = input.org.toLowerCase();
      try {
        d.prepare(
          `INSERT INTO setup_runs (id, org, skill_dir, skill_commit, skill_dirty, run_dir, status, act, error, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'running', ?, NULL, ?, ?)`
        ).run(id, org, input.skillDir, input.skillCommit, input.skillDirty ? 1 : 0, input.runDir, input.act ?? null, at, at);
      } catch (e) {
        busy(org, e);
      }
      return getRun(id)!;
    },

    get: getRun,

    list(org) {
      const rows = d.prepare("SELECT * FROM setup_runs WHERE org = ? ORDER BY created_at DESC, rowid DESC").all(org.toLowerCase()) as RunRow[];
      return rows.map(toRun);
    },

    live: liveRun,

    update(id, patch, now = new Date()) {
      const run = getRun(id);
      if (!run) throw new Error(`No guided setup run ${id}`);
      const next = { ...run, ...patch };
      try {
        d.prepare("UPDATE setup_runs SET status = ?, act = ?, error = ?, skill_commit = ?, skill_dirty = ?, updated_at = ? WHERE id = ?").run(
          next.status,
          next.act,
          next.error,
          next.skillCommit,
          next.skillDirty ? 1 : 0,
          now.toISOString(),
          id
        );
      } catch (e) {
        busy(run.org, e);
      }
      return getRun(id)!;
    },

    beginWrite(runId, write, now = new Date()) {
      const run = getRun(runId);
      if (!run) throw new Error(`No guided setup run ${runId}`);
      if (run.status !== "running") throw new Error(`Guided setup run ${runId} is ${run.status}; changes are made only while it runs`);
      if (!METHODS.includes(write.method)) throw new Error(`Not a write method: ${write.method}`);
      const id = randomUUID();
      d.transaction(() => {
        const { n } = d.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM setup_writes WHERE run_id = ?").get(runId) as { n: number };
        d.prepare(
          `INSERT INTO setup_writes (id, run_id, seq, act, step, method, path, target, body, before, state, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
        ).run(id, runId, n, write.act, write.step, write.method, write.path, write.target, write.body ?? null, write.before ?? null, now.toISOString());
      })();
      return getWrite(id)!;
    },

    settleWrite(id, state, detail = {}, now = new Date()) {
      const write = getWrite(id);
      if (!write) throw new Error(`No guided setup change ${id}`);
      if (!SETTLEABLE.includes(write.state)) throw new Error(`Change ${id} is already ${write.state}`);
      if ((state as SetupWriteState) === "pending") throw new Error("A change can't be settled as pending");
      d.prepare("UPDATE setup_writes SET state = ?, readback = ?, error = ?, settled_at = ? WHERE id = ?").run(
        state,
        detail.readback === undefined ? write.readback : detail.readback,
        detail.error === undefined ? write.error : detail.error,
        state === "unknown" ? null : now.toISOString(),
        id
      );
      return getWrite(id)!;
    },

    writes(runId) {
      const rows = d.prepare(`SELECT ${WRITE_COLUMNS} FROM setup_writes WHERE run_id = ? ORDER BY seq`).all(runId) as WriteRow[];
      return rows.map(toWrite);
    },

    unsettled(runId) {
      const rows = d.prepare(`SELECT ${WRITE_COLUMNS} FROM setup_writes WHERE run_id = ? AND state IN ('pending', 'unknown') ORDER BY seq`).all(runId) as WriteRow[];
      return rows.map(toWrite);
    },

    recoverInterrupted(now = new Date()) {
      const at = now.toISOString();
      return d.transaction(() => {
        const writes = d.prepare("UPDATE setup_writes SET state = 'unknown', error = ? WHERE state = 'pending'").run(INTERRUPTED_WRITE).changes;
        const runs = d
          .prepare(`UPDATE setup_runs SET status = 'stopped', error = ?, updated_at = ? WHERE status IN (${LIVE.map((s) => `'${s}'`).join(", ")})`)
          .run(INTERRUPTED_RUN, at).changes;
        return { runs, writes };
      })();
    },
  };
}
