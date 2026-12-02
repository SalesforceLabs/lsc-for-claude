/**
 * Reads A and B live and plans the copy (`planCopy`). Read-only against both orgs:
 * B is read now, not taken from the compare, so `from` values are what B holds today.
 */

import { collectConfig } from "../../config/collect.js";
import { configReferences } from "./facts.js";
import { inList, query } from "../helpers.js";
import { planCopy, type CopyPlan } from "./copy.js";

export const MAX_COPY_ITEMS = 200;

export interface CopyResult extends CopyPlan {
  /** The org the changes are for (B). */
  target: string;
  generatedAt: string;
}

export async function compareFixes(
  a: string,
  b: string,
  keys: string[],
  labels: { a?: string; b?: string } = {}
): Promise<CopyResult> {
  if (keys.length > MAX_COPY_ITEMS)
    throw new Error(`Copy at most ${MAX_COPY_ITEMS} items at a time.`);
  const [snapA, snapB, profiles, permissionSets] = await Promise.all([
    collectConfig(a, undefined, { strict: true }),
    collectConfig(b, undefined, { strict: true }),
    query("SELECT Name FROM Profile", b),
    query("SELECT Name FROM PermissionSet WHERE IsOwnedByProfile = false", b),
  ]);

  // DB Schema records for objects B doesn't have can't be created there; known before the review says so.
  let bObjects: Set<string> | undefined;
  const wanted = [...configReferences(snapA).objects];
  if (wanted.length) {
    try {
      const rows = await query(
        `SELECT QualifiedApiName FROM EntityDefinition WHERE QualifiedApiName IN (${inList(wanted)})`,
        b,
        true
      );
      bObjects = new Set(rows.map((r) => String(r.QualifiedApiName).toLowerCase()));
    } catch {
      bObjects = undefined;
    }
  }

  const plan = planCopy(snapA, snapB, keys, {
    bProfiles: profiles.map((r) => String(r.Name)),
    bPermissionSets: permissionSets.map((r) => String(r.Name)),
    bObjects,
    aLabel: labels.a,
    bLabel: labels.b,
  });
  return { ...plan, target: b, generatedAt: new Date().toISOString() };
}
