/**
 * Metadata cache checks too involved for a SOQL condition, registered into the `builtin` map.
 * Read-only.
 */

import { runSoqlQuery } from "../salesforce/cli.js";
import type { CheckOutcome } from "./rules-executor.js";

type Row = Record<string, unknown>;

/** Records read at most; a stuck job is rare, so this is plenty. */
export const STUCK_LIMIT = 200;

const str = (v: unknown) => (v == null ? "" : String(v));
const quoteList = (ids: string[]) => ids.map((i) => `'${i.replace(/'/g, "\\'")}'`).join(",");

/**
 * Cache records still New, Validating or Processing since before today. A record counts only
 * while nothing newer has replaced it: when the same profile (or, for a publish's parent record,
 * the org) has an Active cache created after it, the publish it belonged to was superseded and
 * the record is a leftover, not a job that is holding reps back.
 */
async function stuckCacheJobs(org: string): Promise<CheckOutcome> {
  const stuckRes = await runSoqlQuery(
    `SELECT Id, Name, Status, ProfileId, Profile.Name, CreatedDate, LastModifiedDate FROM LifeSciMobileMetadataRecord WHERE Status IN ('New', 'Validating', 'Processing') AND LastModifiedDate < TODAY ORDER BY CreatedDate DESC LIMIT ${STUCK_LIMIT}`,
    org
  );
  if (!stuckRes.success || !stuckRes.data)
    return {
      passed: false,
      message: `Couldn't read the metadata cache records: ${stuckRes.error ?? "no result"}`,
      unavailable: true,
    };
  const stuck = stuckRes.data.records as Row[];
  if (!stuck.length)
    return {
      passed: true,
      message: "No metadata cache record is stuck in New, Validating or Processing.",
    };

  const profileIds = [...new Set(stuck.map((r) => str(r.ProfileId)).filter(Boolean))];
  const hasParents = stuck.some((r) => !r.ProfileId);
  const [byProfile, parents] = await Promise.all([
    profileIds.length
      ? runSoqlQuery(
          `SELECT ProfileId, MAX(CreatedDate) latest FROM LifeSciMobileMetadataRecord WHERE Status = 'Active' AND ProfileId IN (${quoteList(profileIds)}) GROUP BY ProfileId`,
          org
        )
      : null,
    hasParents
      ? runSoqlQuery(
          `SELECT MAX(CreatedDate) latest FROM LifeSciMobileMetadataRecord WHERE Status = 'Active' AND ProfileId = null`,
          org
        )
      : null,
  ]);
  if ((byProfile && !byProfile.success) || (parents && !parents.success))
    return {
      passed: false,
      message: `Couldn't read the active metadata caches: ${(byProfile?.error ?? parents?.error) || "no result"}`,
      unavailable: true,
    };
  const latest = new Map<string, number>();
  for (const r of (byProfile?.data?.records ?? []) as Row[])
    latest.set(str(r.ProfileId), Date.parse(str(r.latest)));
  const parentLatest = Date.parse(str(((parents?.data?.records ?? []) as Row[])[0]?.latest));

  const replaced = (r: Row) => {
    const newest = r.ProfileId ? latest.get(str(r.ProfileId)) : parentLatest;
    return newest !== undefined && !Number.isNaN(newest) && newest > Date.parse(str(r.CreatedDate));
  };
  const live = stuck.filter((r) => !replaced(r));
  const leftovers = stuck.length - live.length;
  const leftoverNote = leftovers
    ? ` ${leftovers} older record${leftovers === 1 ? " is" : "s are"} still marked New, Validating or Processing, but a newer publish for the same profile is active, so ${leftovers === 1 ? "it is a leftover" : "they are leftovers"} and can be ignored.`
    : "";
  if (!live.length)
    return { passed: true, message: `No metadata cache job is stuck.${leftoverNote}` };
  const more = stuck.length === STUCK_LIMIT ? " (the newest " + STUCK_LIMIT + " were read)" : "";
  return {
    passed: false,
    message: `${live.length} metadata cache record${live.length === 1 ? " has" : "s have"} been New, Validating or Processing since before today with no newer active cache for ${live.length === 1 ? "its" : "their"} profile${more}.${leftoverNote}`,
    details: {
      records: live.map((r) => ({
        Name: `${str(r.Name)} (${str(r.Status)}, ${str((r.Profile as Row | null)?.Name) || "publish job"}, started ${str(r.CreatedDate).slice(0, 10)})`,
        Id: r.Id,
      })),
    },
  };
}

export const CACHE_BUILTIN: Record<string, (org: string) => Promise<CheckOutcome>> = {
  "stuck-cache-jobs": stuckCacheJobs,
};
