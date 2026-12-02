/**
 * Reading one side of a compare from the org: facts, LSC configuration, the
 * metadata listing and the retrieve. Choosing what to retrieve (`selectMembers`)
 * is pure so both sides retrieve the same package — a profile's file only covers
 * the objects, layouts, tabs and apps in its package.
 */

import { SNAPSHOT_VERSION, type ConfigSnapshot } from "../../config/types.js";
import type { FileProperties } from "../../salesforce/direct-metadata.js";
import { FEATURES } from "../features.js";
import {
  BROAD_LIMIT,
  LSC_PERMSET_RE,
  profileDisplayName,
  typesFor,
  type MetadataTypeDef,
} from "./metadata-types.js";
import type { CompareScope } from "./types.js";

export const LSC_OBJECTS: ReadonlySet<string> = new Set(
  FEATURES.flatMap((f) => f.objects.map((o) => o.toLowerCase()))
);

export interface References {
  profiles: Set<string>;
  permissionSets: Set<string>;
  objects: Set<string>;
}

export interface Member {
  type: string;
  fullName: string;
}

/** Code from an installed package can't be read, so it's never retrieved. */
const HIDDEN_WHEN_MANAGED = new Set([
  "ApexClass",
  "ApexTrigger",
  "ApexPage",
  "LightningComponentBundle",
  "AuraDefinitionBundle",
]);

const installed = (p: FileProperties) =>
  !!p.manageableState && p.manageableState !== "unmanaged" && p.manageableState !== "unknown";

/**
 * The members to retrieve from both sides' listings (union), by scope. LSC scope
 * keeps objects LSC uses (Studio's features plus what DB Schema syncs on either
 * side), their layouts and quick actions, every tab, app, Lightning page, trigger
 * and flow (pages, triggers and flows are narrowed to LSC objects after reading),
 * the profiles and permission sets the Admin Console assigns, and LSC-named
 * permission sets. Broad adds every custom object and the broad types.
 */
export function selectMembers(
  scope: CompareScope,
  listings: FileProperties[][],
  refs: References
): { core: Member[]; rest: Member[]; cut: number } {
  const defs = typesFor(scope);
  const objects = new Set([...LSC_OBJECTS, ...refs.objects]);
  const seen = new Map<string, Member & { def: MetadataTypeDef }>();
  for (const p of listings.flat()) {
    const def = defs.find((d) => d.type === p.type);
    if (!def || !p.fullName) continue;
    if (installed(p) && HIDDEN_WHEN_MANAGED.has(p.type)) continue;
    const key = `${p.type}:${p.fullName.toLowerCase()}`;
    if (!seen.has(key)) seen.set(key, { type: p.type, fullName: p.fullName, def });
  }
  const all = [...seen.values()];
  const objectKept = (name: string) =>
    objects.has(name.toLowerCase()) || (scope === "broad" && /__c$/i.test(name));

  const keep = (m: Member & { def: MetadataTypeDef }): boolean => {
    switch (m.type) {
      case "CustomObject":
        return objectKept(m.fullName);
      case "Layout":
        return objectKept(m.fullName.split("-")[0]);
      case "QuickAction":
        return !m.fullName.includes(".") || objectKept(m.fullName.split(".")[0]);
      case "Profile":
        return scope === "broad" || refs.profiles.has(profileDisplayName(m.fullName).toLowerCase());
      case "PermissionSet":
        return (
          scope === "broad" ||
          refs.permissionSets.has(m.fullName.toLowerCase()) ||
          LSC_PERMSET_RE.test(m.fullName)
        );
      default:
        return true;
    }
  };

  const chosen = all
    .filter(keep)
    .sort((a, b) => a.type.localeCompare(b.type) || a.fullName.localeCompare(b.fullName));
  const core = chosen.filter((m) => m.def.core).map(({ type, fullName }) => ({ type, fullName }));
  let rest = chosen.filter((m) => !m.def.core).map(({ type, fullName }) => ({ type, fullName }));
  let cut = 0;
  if (scope === "broad" && core.length + rest.length > BROAD_LIMIT) {
    const room = Math.max(0, BROAD_LIMIT - core.length);
    cut = rest.length - room;
    rest = rest.slice(0, room);
  }
  return { core, rest, cut };
}

/** LSC scope keeps Lightning pages, triggers and flows on LSC objects (pages and flows with no object too, except flows). */
export function keepAfterRead(
  scope: CompareScope,
  type: string,
  objects: (string | null | undefined)[],
  refs: References
): boolean {
  if (scope !== "lsc") return true;
  const lsc = (o?: string | null) =>
    !!o && (LSC_OBJECTS.has(o.toLowerCase()) || refs.objects.has(o.toLowerCase()));
  if (type === "FlexiPage") return objects.some((o) => !o || lsc(o));
  if (type === "ApexTrigger" || type === "Flow") return objects.some(lsc);
  return true;
}

/** Profiles, permission sets and objects referenced by either side's configuration. */
export function mergeReferences(...refs: References[]): References {
  const out: References = { profiles: new Set(), permissionSets: new Set(), objects: new Set() };
  for (const r of refs) {
    r.profiles.forEach((x) => out.profiles.add(x));
    r.permissionSets.forEach((x) => out.permissionSets.add(x));
    r.objects.forEach((x) => out.objects.add(x));
  }
  return out;
}

export const emptySnapshot = (org: string): ConfigSnapshot => ({
  exportedAt: new Date().toISOString(),
  sourceOrg: org,
  version: SNAPSHOT_VERSION,
});

/** The lower of two API versions ("66.0" < "67.0"); both sides retrieve at it. */
export function lowerVersion(a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return parseFloat(a) <= parseFloat(b) ? a : b;
}
