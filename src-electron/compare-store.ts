import { createHash } from "crypto";
import fs from "fs";
import path from "path";

/**
 * Compare orgs: the last finished compare for each org (as org A), kept in userData
 * `compare-results/` so it is still there the next time the app opens. One file per org,
 * named by a hash of its lowercased username; a new compare replaces it. Configuration
 * and metadata only — no customer records — so it can sit on disk like snapshots do.
 */

/** The saved job, as the renderer had it: `{ state: "done", result, … }`. */
export type SavedCompare = Record<string, unknown> & { state: "done"; result: unknown };

const fileFor = (dir: string, org: string) =>
  path.join(dir, `${createHash("sha1").update(org.trim().toLowerCase()).digest("hex")}.json`);

const isDone = (job: unknown): job is SavedCompare =>
  !!job &&
  typeof job === "object" &&
  (job as { state?: unknown }).state === "done" &&
  !!(job as { result?: unknown }).result &&
  typeof (job as { result?: unknown }).result === "object";

export function loadCompare(dir: string, org: string): SavedCompare | null {
  if (!org.trim()) return null;
  try {
    const data = JSON.parse(fs.readFileSync(fileFor(dir, org), "utf-8"));
    return isDone(data?.job) ? data.job : null;
  } catch {
    return null;
  }
}

/** Keep a finished compare; anything else (running, failed, cancelled) is refused. */
export function saveCompare(dir: string, org: string, job: unknown): boolean {
  if (!org.trim() || !isDone(job)) return false;
  fs.mkdirSync(dir, { recursive: true });
  const file = fileFor(dir, org);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(
    tmp,
    JSON.stringify({ org: org.trim().toLowerCase(), savedAt: new Date().toISOString(), job })
  );
  fs.renameSync(tmp, file);
  return true;
}
