/**
 * Org facts and LSC configuration for one side of a compare: settings, packages,
 * licenses and the territory model, plus the Admin Console records and trigger
 * handlers. Conversions to comparable items are pure and exported for tests.
 */

import { flattenSnapshot, type FlatRecord } from "../../config/config-diff.js";
import type { ConfigSnapshot } from "../../config/types.js";
import { MOBILE_CATEGORIES } from "../change-helpers.js";
import { featureForRecord } from "../drift-diff.js";
import type { Comparable, SectionDef } from "./diff.js";
import type { CompareSideInfo } from "./types.js";

export const ORG_SECTIONS: SectionDef[] = [
  { id: "org:settings", title: "Org settings", group: "org" },
  { id: "org:packages", title: "Installed packages", group: "org" },
  { id: "org:psl", title: "Permission set licenses", group: "org" },
  { id: "org:territory", title: "Territory model", group: "org" },
];

export const CONFIG_SECTIONS: SectionDef[] = [
  { id: "config:TriggerHandler", title: "Trigger handlers", group: "config" },
  { id: "config:DbSchema", title: "DB Schema (object sync)", group: "config" },
  { id: "config:actions", title: "Quick and custom actions", group: "config" },
  { id: "config:UISchema", title: "UI Settings (iPad tabs)", group: "config" },
  { id: "config:settings", title: "Admin Console settings", group: "config" },
];

export type Row = Record<string, unknown>;

const str = (v: unknown) =>
  v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);

export interface OrgFactsInput {
  org?: Row;
  apiVersion?: string;
  packages?: Row[];
  psls?: Row[];
  territoryModels?: Row[];
}

const nested = (row: Row, path: string): unknown =>
  path
    .split(".")
    .reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Row)[k] : undefined), row);

/** Org facts as comparable items. Edition, sandbox and instance are shown as context, not compared. */
export function orgFactItems(input: OrgFactsInput): Comparable[] {
  const out: Comparable[] = [];
  const fact = (
    section: string,
    key: string,
    name: string,
    values: Record<string, string>,
    extra: Partial<Comparable> = {}
  ) =>
    out.push({ key, group: "org", section, type: "Org", name, featureId: null, values, ...extra });

  if (input.org) {
    const o = input.org;
    fact("org:settings", "org:locale", "Locale and language", {
      "Default locale": str(o.DefaultLocaleSidKey),
      Language: str(o.LanguageLocaleKey),
      "Time zone": str(o.TimeZoneSidKey),
    });
  }
  if (input.apiVersion)
    fact("org:settings", "org:api", "API version", { Version: input.apiVersion });

  for (const p of input.packages ?? []) {
    const name =
      str(nested(p, "SubscriberPackage.Name")) ||
      str(nested(p, "SubscriberPackage.NamespacePrefix"));
    const ns = str(nested(p, "SubscriberPackage.NamespacePrefix"));
    const v = (k: string) => str(nested(p, `SubscriberPackageVersion.${k}`));
    const version = [v("MajorVersion"), v("MinorVersion"), v("PatchVersion")]
      .filter(Boolean)
      .join(".");
    fact("org:packages", `pkg:${(ns || name).toLowerCase()}`, name, {
      Version: `${version}${v("BuildNumber") ? ` (build ${v("BuildNumber")})` : ""}`,
      ...(ns ? { Namespace: ns } : {}),
    });
  }

  for (const l of input.psls ?? []) {
    const dev = str(l.DeveloperName);
    fact(
      "org:psl",
      `psl:${dev.toLowerCase()}`,
      str(l.MasterLabel) || dev,
      { Licenses: str(l.TotalLicenses), Status: str(l.Status) },
      /lifesci|lsc|health/i.test(dev) ? { featureId: "territory-users" } : {}
    );
  }

  const active = (input.territoryModels ?? []).find((m) => m.State === "Active");
  if (input.territoryModels) {
    fact(
      "org:territory",
      "territory:active",
      "Active territory model",
      {
        Model: active ? str(active.DeveloperName) : "(none)",
        ...(active ? { Name: str(active.Name) } : {}),
      },
      { featureId: "territory-users" }
    );
  }
  return out;
}

export function sideInfo(
  org: string,
  row: Row | undefined,
  instanceUrl?: string,
  apiVersion?: string
): CompareSideInfo {
  return {
    org,
    // The alias the user picked reads better in "Only in …" than the org's Name, which is often a trial default.
    label: org,
    ...(row && str(row.Name) ? { name: str(row.Name) } : {}),
    ...(instanceUrl ? { instanceUrl } : {}),
    ...(row?.Id ? { orgId: str(row.Id) } : {}),
    ...(row ? { isSandbox: row.IsSandbox === true, orgType: str(row.OrganizationType) } : {}),
    ...(apiVersion ? { apiVersion } : {}),
  };
}

function configSection(rec: FlatRecord): string {
  if (rec.kind === "triggerHandler") return "config:TriggerHandler";
  if (rec.category === "DbSchema") return "config:DbSchema";
  if (rec.category === "QuickAction" || rec.category === "CustomAction") return "config:actions";
  if (rec.category === "UISchema") return "config:UISchema";
  return "config:settings";
}

const assignmentName = (a: { level: string; name: string }) => `${a.level || "Profile"}: ${a.name}`;

/** Admin Console records and trigger handlers as comparable items. */
export function configItems(snapshot: ConfigSnapshot): Comparable[] {
  const out: Comparable[] = [];
  for (const [key, rec] of flattenSnapshot(snapshot)) {
    const values: Record<string, string> = {};
    for (const [k, v] of Object.entries(rec.fields)) values[k] = str(v);
    if (rec.kind === "record") values["Org level"] = rec.isOrgLevel ? "Yes" : "No";
    out.push({
      key: `config:${key}`,
      group: "config",
      section: configSection(rec),
      type: rec.kind === "triggerHandler" ? "Trigger handler" : rec.category,
      name: rec.developerName,
      ...(rec.label ? { label: rec.label } : {}),
      featureId: featureForRecord(rec),
      ...(MOBILE_CATEGORIES.has(rec.category) ? { ipad: true } : {}),
      ...(rec.kind === "record" ? { values } : {}),
      ...(rec.isActive !== undefined ? { active: rec.isActive } : {}),
      ...(rec.kind === "record" ? { assignments: rec.assignments.map(assignmentName) } : {}),
    });
  }
  return out;
}

/** Profiles and permission sets the Admin Console assigns records to, and DB Schema objects. */
export function configReferences(snapshot: ConfigSnapshot): {
  profiles: Set<string>;
  permissionSets: Set<string>;
  objects: Set<string>;
} {
  const profiles = new Set<string>();
  const permissionSets = new Set<string>();
  const objects = new Set<string>();
  for (const rec of flattenSnapshot(snapshot).values()) {
    for (const a of rec.assignments) {
      if ((a.level || "Profile") === "Profile") profiles.add(a.name.toLowerCase());
      else if (/permission/i.test(a.level)) permissionSets.add(a.name.toLowerCase());
    }
    if (rec.category === "DbSchema" && typeof rec.fields.SObject === "string")
      objects.add(rec.fields.SObject.toLowerCase());
  }
  return { profiles, permissionSets, objects };
}
