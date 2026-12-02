/**
 * Copy A → B for Admin Console configuration (pure): turns what differs between two
 * fresh configuration snapshots into ordinary Studio changes for org B's tray. Nothing
 * is written here. `from` values come from B's snapshot (read just before), so a stale
 * compare can't queue old values. It never deletes what only B has, never clears a
 * value, and says why for everything it leaves out (`skipped`) or changes in part
 * (`notes`) — a profile A uses that B doesn't have is named, never dropped silently.
 */

import { flattenSnapshot, type FlatRecord } from "../../config/config-diff.js";
import type { ConfigSnapshot } from "../../config/types.js";
import { MOBILE_CATEGORIES } from "../change-helpers.js";
import { splitList } from "../helpers.js";
import type { ConfigFieldInput, CreateConfigFix, RecordRef, StudioFix } from "../types.js";

export interface CopyChange {
  /** The compare item it came from (`config:record:<name>`). */
  key: string;
  fix: StudioFix;
  /** Profiles whose iPads it reaches, for Publish to iPad; absent = everyone / unknown. */
  affects?: string[];
}

export interface CopySkip {
  key: string;
  name: string;
  why: string;
}

export interface CopyNote {
  key: string;
  name: string;
  text: string;
}

export interface CopyPlan {
  changes: CopyChange[];
  skipped: CopySkip[];
  notes: CopyNote[];
}

/** What B has, for matching by name and checking before the review does. */
export interface CopyContext {
  bProfiles: string[];
  bPermissionSets: string[];
  /** Objects B has (lower-cased), for DB Schema records; undefined when it couldn't be read. */
  bObjects?: Set<string>;
  /** The orgs' names as the page shows them, for the reasons; "A" / "B" when not given. */
  aLabel?: string;
  bLabel?: string;
}

const aName = (ctx: CopyContext) => ctx.aLabel?.trim() || "A";
const bName = (ctx: CopyContext) => ctx.bLabel?.trim() || "B";
export const neverDeletes = (ctx: CopyContext) =>
  `Copying never deletes what only ${bName(ctx)} has.`;

type Scalar = string | number | boolean | null;

/** Set by the Admin Console's own validation; never copied. */
const SYSTEM_FIELDS: Record<string, Set<string>> = {
  DbSchema: new Set(["Status", "Errors"]),
};

/** The compare item key's record part: `config:record:foo` → `record:foo`. */
export const recordKeyOf = (itemKey: string): string | null =>
  itemKey.startsWith("config:") ? itemKey.slice("config:".length) : null;

const norm = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
const isEmpty = (v: unknown) => v === null || v === undefined || v === "";
const isScalar = (v: unknown): v is Scalar =>
  v === null || ["string", "number", "boolean"].includes(typeof v);
const lower = (s: string) => s.toLowerCase();

/** Names A uses that B has (in B's spelling), and those it doesn't. */
export function matchNames(
  names: string[],
  available: string[]
): { found: string[]; missing: string[] } {
  const byName = new Map(available.map((n) => [lower(n), n]));
  const found: string[] = [];
  const missing: string[] = [];
  for (const n of names) {
    const hit = byName.get(lower(n));
    if (hit) {
      if (!found.includes(hit)) found.push(hit);
    } else missing.push(n);
  }
  return { found, missing };
}

const listOf = (rec: FlatRecord, level: "Profile" | "PermissionSet") =>
  rec.assignments.filter((a) => (a.level || "Profile") === level).map((a) => a.name);

const label = (rec: FlatRecord) => rec.label || rec.developerName;

function refOf(rec: FlatRecord): RecordRef {
  return rec.kind === "triggerHandler"
    ? { type: "triggerHandler", developerName: rec.developerName, label: label(rec) }
    : {
        type: "config",
        category: rec.category,
        developerName: rec.developerName,
        label: label(rec),
      };
}

function createFix(
  a: FlatRecord,
  ctx: CopyContext
): { fix: CreateConfigFix; affects?: string[]; notes: string[] } | { skip: string } {
  const notes: string[] = [];
  if (!a.category)
    return { skip: `Its category isn't known, so Studio can't create it in ${bName(ctx)}.` };
  const skip = SYSTEM_FIELDS[a.category];
  const fields: ConfigFieldInput[] = [];
  for (const [name, value] of Object.entries(a.fields)) {
    if (skip?.has(name) || isEmpty(value)) continue;
    if (!isScalar(value))
      return { skip: `Its ${name} value isn't plain text, a number or true/false.` };
    const dataType = a.fieldTypes[name];
    fields.push({ name, value, ...(dataType ? { dataType } : {}) });
  }

  if (a.category === "DbSchema" && ctx.bObjects) {
    const obj = String(a.fields.SObject ?? "");
    if (obj && !ctx.bObjects.has(lower(obj)))
      return { skip: `${obj} isn't an object in ${bName(ctx)}, so it can't sync there.` };
  }

  // The Profiles field (actions) names profiles too; keep the ones B has.
  const inField = fields.find((f) => f.name === "Profiles" && typeof f.value === "string");
  if (inField) {
    const wanted = splitList(inField.value);
    const { found, missing } = matchNames(wanted, ctx.bProfiles);
    if (wanted.length && !found.length)
      return {
        skip: `Every profile it names (${missing.join(", ")}) is missing in ${bName(ctx)}, and with none listed it would show to every profile.`,
      };
    if (missing.length)
      notes.push(`Not in ${bName(ctx)}, left off Profiles: ${missing.join(", ")}.`);
    inField.value = found.join(String(inField.value).includes(";") ? ";" : ", ");
  }

  const wantedProfiles = listOf(a, "Profile");
  const profiles = matchNames(wantedProfiles, ctx.bProfiles);
  if (profiles.missing.length)
    notes.push(
      `Profiles ${bName(ctx)} doesn't have, not assigned: ${profiles.missing.join(", ")}.`
    );
  const sets = matchNames(listOf(a, "PermissionSet"), ctx.bPermissionSets);
  if (sets.missing.length)
    notes.push(
      `Permission sets ${bName(ctx)} doesn't have, not assigned: ${sets.missing.join(", ")}.`
    );
  if (a.isOrgLevel)
    notes.push("It's org level in A; Studio creates it assigned to profiles, not org level.");

  // A record that reached only some profiles in A must not reach everyone in B.
  const lostEveryProfile = wantedProfiles.length > 0 && profiles.found.length === 0;
  const active = a.isActive === true && !lostEveryProfile;
  if (a.isActive === true && lostEveryProfile)
    notes.push(`None of its profiles are in ${bName(ctx)}, so it's created switched off.`);

  const fix: CreateConfigFix = {
    kind: "createConfigRecord",
    label: `Create ${label(a)}`,
    category: a.category,
    developerName: a.developerName,
    recordLabel: label(a),
    fields,
    profiles: profiles.found,
    permissionSets: sets.found,
    active,
  };
  const affects = MOBILE_CATEGORIES.has(a.category)
    ? [...new Set([...profiles.found, ...splitList(inField?.value)])]
    : [];
  return { fix, ...(affects.length ? { affects } : {}), notes };
}

/** The changes that make B's copy of one record match A's, additive only. */
function updateFixes(
  a: FlatRecord,
  b: FlatRecord,
  ctx: CopyContext
): { changes: { fix: StudioFix; affects?: string[] }[]; skipped: string[]; notes: string[] } {
  const changes: { fix: StudioFix; affects?: string[] }[] = [];
  const skipped: string[] = [];
  const notes: string[] = [];
  const mobile = MOBILE_CATEGORIES.has(b.category);
  const bProfileNames = listOf(b, "Profile");
  const reach = (extra: string[] = []) => {
    const all = [...new Set([...bProfileNames, ...extra])];
    return mobile && all.length ? { affects: all } : {};
  };

  if (a.category !== b.category) {
    return {
      changes,
      skipped: [
        `It's a ${a.category} record in ${aName(ctx)} and a ${b.category} record in ${bName(ctx)}.`,
      ],
      notes,
    };
  }

  // Fields.
  if (a.kind === "record") {
    const system = SYSTEM_FIELDS[b.category];
    for (const name of Object.keys(a.fields).sort()) {
      if (system?.has(name)) continue;
      const to = a.fields[name];
      const inB = name in b.fields;
      const from = b.fields[name];
      if (inB && norm(from) === norm(to)) continue;
      if (isEmpty(to)) {
        skipped.push(
          `${name} is empty in ${aName(ctx)}; copying doesn't clear a value in ${bName(ctx)}.`
        );
        continue;
      }
      if (!inB) {
        skipped.push(
          `${bName(ctx)} has no ${name} value yet; Studio edits values that exist, it doesn't add them.`
        );
        continue;
      }
      if (!isScalar(to) || !isScalar(from)) {
        skipped.push(`${name} isn't plain text, a number or true/false.`);
        continue;
      }
      let value: Scalar = to;
      if (name === "Profiles" && typeof to === "string") {
        const wanted = splitList(to);
        const { found, missing } = matchNames(wanted, ctx.bProfiles);
        if (wanted.length && !found.length) {
          skipped.push(
            `Profiles: every profile ${aName(ctx)} names (${missing.join(", ")}) is missing in ${bName(ctx)}, and with none listed it would show to every profile.`
          );
          continue;
        }
        if (missing.length)
          notes.push(`Not in ${bName(ctx)}, left off Profiles: ${missing.join(", ")}.`);
        value = found.join(to.includes(";") ? ";" : ", ");
        if (norm(value) === norm(from)) continue;
      }
      changes.push({
        fix: {
          kind: "setConfigField",
          label: `Set ${name} on ${label(b)}`,
          category: b.category,
          developerName: b.developerName,
          recordLabel: label(b),
          field: name,
          from,
          to: value,
        },
        ...reach(name === "Profiles" ? splitList(value) : []),
      });
    }
  }

  // Profile assignments: add what A has and B lacks; never remove.
  if (a.kind === "record") {
    const heldLower = new Set(bProfileNames.map(lower));
    const wanted = listOf(a, "Profile").filter((n) => !heldLower.has(lower(n)));
    const { found, missing } = matchNames(wanted, ctx.bProfiles);
    if (missing.length)
      skipped.push(
        `Profiles ${bName(ctx)} doesn't have, so they can't be assigned: ${missing.join(", ")}.`
      );
    if (found.length) {
      changes.push({
        fix: {
          kind: "setProfileAssignments",
          label: `Profiles on ${label(b)}: add ${found.join(", ")}`,
          category: b.category,
          developerName: b.developerName,
          recordLabel: label(b),
          from: bProfileNames,
          to: [...bProfileNames, ...found],
        },
        ...(mobile ? { affects: [...new Set([...bProfileNames, ...found])] } : {}),
      });
    }
    const setsHeld = new Set(listOf(b, "PermissionSet").map(lower));
    const setsMissing = listOf(a, "PermissionSet").filter((n) => !setsHeld.has(lower(n)));
    if (setsMissing.length)
      skipped.push(
        `Permission set assignments aren't copied yet (${setsMissing.join(", ")}). Assign them in the Admin Console.`
      );
    if (a.isOrgLevel !== undefined && b.isOrgLevel !== undefined && a.isOrgLevel !== b.isOrgLevel)
      skipped.push(
        `It's ${a.isOrgLevel ? "org level" : "not org level"} in ${aName(ctx)} and ${b.isOrgLevel ? "org level" : "not"} in ${bName(ctx)}; Studio can't change that.`
      );
  }

  // Active switch last, so a record is switched on after its values are right.
  if (a.isActive !== undefined && b.isActive !== undefined && a.isActive !== b.isActive) {
    const to = a.isActive;
    changes.push({
      fix: {
        kind: "setActive",
        label: `${to ? "Activate" : "Deactivate"} ${label(b)}`,
        record: refOf(b),
        from: b.isActive,
        to,
      },
      ...reach(),
    });
  }
  return { changes, skipped, notes };
}

/** The Studio changes that copy the given compare items (A → B). Pure; `a` and `b` are fresh snapshots. */
export function planCopy(
  a: ConfigSnapshot,
  b: ConfigSnapshot,
  itemKeys: string[],
  ctx: CopyContext
): CopyPlan {
  const flatA = flattenSnapshot(a);
  const flatB = flattenSnapshot(b);
  const plan: CopyPlan = { changes: [], skipped: [], notes: [] };

  for (const itemKey of [...new Set(itemKeys)]) {
    const k = recordKeyOf(itemKey);
    const x = k ? flatA.get(k) : undefined;
    const y = k ? flatB.get(k) : undefined;
    const name = (x ?? y)?.developerName ?? itemKey.replace(/^config:(record|th):/, "");
    const skip = (why: string) => plan.skipped.push({ key: itemKey, name, why });
    const note = (text: string) => plan.notes.push({ key: itemKey, name, text });

    if (!k) {
      skip("Only Admin Console configuration can be copied. Metadata isn't supported yet.");
      continue;
    }
    if (!x && !y) {
      skip("It isn't in either org any more. Compare again.");
      continue;
    }
    if (!x) {
      skip(`Only ${bName(ctx)} has it. ${neverDeletes(ctx)}`);
      continue;
    }
    if (!y) {
      if (x.kind === "triggerHandler") {
        skip(
          `${bName(ctx)} has no trigger handler by this name. Handlers come with the package and can't be created.`
        );
        continue;
      }
      const created = createFix(x, ctx);
      if ("skip" in created) {
        skip(created.skip);
        continue;
      }
      plan.changes.push({
        key: itemKey,
        fix: created.fix,
        ...(created.affects ? { affects: created.affects } : {}),
      });
      created.notes.forEach(note);
      continue;
    }
    const done = updateFixes(x, y, ctx);
    for (const c of done.changes) plan.changes.push({ key: itemKey, ...c });
    done.skipped.forEach(skip);
    done.notes.forEach(note);
    if (!done.changes.length && !done.skipped.length)
      skip(`${bName(ctx)} already matches ${aName(ctx)}. Nothing to copy.`);
  }
  return plan;
}
