/**
 * Profile and permission set entries that only say "that thing isn't in the
 * other org" (pure). A profile in A that lists an app, tab, class, object or
 * field B doesn't have differs from B's profile for that reason alone, and the
 * missing thing is already reported in its own section. Such an entry is left
 * out of both sides when we know the thing is missing: its metadata type was
 * listed on that side, or the object it sits on was read there. A type we
 * couldn't list is never guessed at.
 */

import type { Comparable } from "./diff.js";
import { itemKey, listingKey } from "./normalize.js";

/** What one side told us about which things exist. */
export interface SideKnowledge {
  /** Metadata types listed on this side without error. */
  listedTypes: ReadonlySet<string>;
  /** `listingKey(type, fullName)` of every listed component. */
  members: ReadonlySet<string>;
  /** Keys of the object, field and record type items read from this side. */
  readKeys: ReadonlySet<string>;
}

export function sideKnowledge(
  listed: { type: string; fullName: string }[],
  listedTypes: Iterable<string>,
  readKeys: Iterable<string>
): SideKnowledge {
  const members = new Set<string>();
  for (const p of listed) {
    members.add(listingKey(p.type, p.fullName));
    const decoded = safeDecode(p.fullName);
    if (decoded !== p.fullName) members.add(listingKey(p.type, decoded));
  }
  return { listedTypes: new Set(listedTypes), members, readKeys: new Set(readKeys) };
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

const isCustom = (name: string) => name.includes("__");

function member(k: SideKnowledge, type: string, name: string): boolean | undefined {
  if (!k.listedTypes.has(type)) return undefined;
  return k.members.has(listingKey(type, name)) || k.members.has(listingKey(type, safeDecode(name)));
}

/** True / false when this side is known to have / lack what the entry refers to, else undefined. */
export function existsOn(k: SideKnowledge, tag: string, id: string): boolean | undefined {
  if (!id) return undefined;
  switch (tag) {
    case "applicationVisibilities":
      return id.startsWith("standard__") ? undefined : member(k, "CustomApplication", id);
    case "tabVisibilities":
      return isCustom(id) ? member(k, "CustomTab", id) : undefined;
    case "classAccesses":
      return member(k, "ApexClass", id);
    case "pageAccesses":
      return member(k, "ApexPage", id);
    case "flowAccesses":
      return member(k, "Flow", id);
    case "customPermissions":
      return member(k, "CustomPermission", id);
    case "objectPermissions":
    case "customMetadataTypeAccesses":
    case "customSettingAccesses":
      return isCustom(id) ? member(k, "CustomObject", id) : undefined;
    case "layoutAssignments":
      return member(k, "Layout", id.split(" · ")[0]);
    case "fieldPermissions":
    case "recordTypeVisibilities": {
      const dot = id.indexOf(".");
      if (dot < 0) return undefined;
      const object = id.slice(0, dot);
      const field = tag === "fieldPermissions";
      if (isCustom(object) && member(k, "CustomObject", object) === false) return false;
      // Fields and record types are only known for objects whose file was read.
      if (!k.readKeys.has(itemKey("CustomObject", object))) return undefined;
      if (field && !isCustom(id.slice(dot + 1))) return undefined;
      return k.readKeys.has(itemKey(field ? "CustomField" : "RecordType", id));
    }
    default:
      return undefined;
  }
}

/** `tag id` → its parts; a key repeated for one identity gets trailing " ·". */
function splitEntry(key: string): { tag: string; id: string } {
  const space = key.indexOf(" ");
  if (space < 0) return { tag: key, id: "" };
  let id = key.slice(space + 1);
  while (id.endsWith(" ·")) id = id.slice(0, -2);
  return { tag: key.slice(0, space), id };
}

const ENTRY_TYPES = new Set(["Profile", "PermissionSet"]);

/**
 * Remove, from profiles and permission sets present on both sides, each entry
 * that differs only because what it names is missing from one org. Returns new
 * lists, and how many entries were left out per type.
 */
export function dropMissingReferences(
  a: Comparable[],
  b: Comparable[],
  ka: SideKnowledge,
  kb: SideKnowledge
): { a: Comparable[]; b: Comparable[]; left: Record<string, number> } {
  const left: Record<string, number> = {};
  const byKeyB = new Map(
    b.filter((i) => ENTRY_TYPES.has(i.type) && i.values).map((i) => [i.key, i])
  );
  const dropA = new Map<string, Set<string>>();
  for (const x of a) {
    const y = byKeyB.get(x.key);
    if (!ENTRY_TYPES.has(x.type) || !x.values || !y?.values) continue;
    const drop = new Set<string>();
    for (const name of new Set([...Object.keys(x.values), ...Object.keys(y.values)])) {
      if ((x.values[name] ?? "") === (y.values[name] ?? "")) continue;
      const { tag, id } = splitEntry(name);
      if (existsOn(ka, tag, id) === false || existsOn(kb, tag, id) === false) drop.add(name);
    }
    if (!drop.size) continue;
    dropA.set(x.key, drop);
    left[x.type] = (left[x.type] ?? 0) + drop.size;
  }
  if (!dropA.size) return { a, b, left };
  const strip = (items: Comparable[]) =>
    items.map((i) => {
      const drop = dropA.get(i.key);
      if (!drop || !i.values) return i;
      return {
        ...i,
        values: Object.fromEntries(Object.entries(i.values).filter(([n]) => !drop.has(n))),
      };
    });
  return { a: strip(a), b: strip(b), left };
}

export function leftOutNote(count: number): string {
  return `Left out ${count.toLocaleString("en-US")} ${count === 1 ? "entry" : "entries"} about apps, tabs, objects, fields and other things that exist in only one org.`;
}
