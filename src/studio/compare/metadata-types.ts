/**
 * The metadata types org compare reads, where each lives in a Metadata API
 * retrieve, and how its file is compared.
 */

import type { CompareScope } from "./types.js";

export type CompareMode =
  /** Children are a set: sorted, then compared entry by entry (Profile, PermissionSet). */
  | "entries"
  /** Children are a set: sorted, then compared as text. */
  | "sorted"
  /** Order matters (layouts, pages, flows): compared as the file reads. */
  | "ordered";

export interface MetadataTypeDef {
  type: string;
  /** Folder in a Metadata API format retrieve. */
  folder: string;
  /** File suffix; bundles (LWC, Aura) have none — the folder is the item. */
  suffix?: string;
  title: string;
  scope: Exclude<CompareScope, "config">;
  mode: CompareMode;
  /** Shown on the iPad (read into the metadata cache, or the tab bar). */
  ipad?: boolean;
  /** Read in the first retrieve with objects, layouts, tabs and apps — a profile's file only covers what's in its package. */
  core?: boolean;
}

export const METADATA_TYPES: MetadataTypeDef[] = [
  {
    type: "CustomObject",
    folder: "objects",
    suffix: "object",
    title: "Objects",
    scope: "lsc",
    mode: "sorted",
    core: true,
  },
  {
    type: "Layout",
    folder: "layouts",
    suffix: "layout",
    title: "Page layouts",
    scope: "lsc",
    mode: "ordered",
    ipad: true,
    core: true,
  },
  {
    type: "FlexiPage",
    folder: "flexipages",
    suffix: "flexipage",
    title: "Lightning pages",
    scope: "lsc",
    mode: "ordered",
    ipad: true,
  },
  {
    type: "QuickAction",
    folder: "quickActions",
    suffix: "quickAction",
    title: "Quick actions",
    scope: "lsc",
    mode: "ordered",
  },
  {
    type: "CustomTab",
    folder: "tabs",
    suffix: "tab",
    title: "Tabs",
    scope: "lsc",
    mode: "sorted",
    ipad: true,
    core: true,
  },
  {
    type: "CustomApplication",
    folder: "applications",
    suffix: "app",
    title: "Apps",
    scope: "lsc",
    mode: "ordered",
    ipad: true,
    core: true,
  },
  {
    type: "Profile",
    folder: "profiles",
    suffix: "profile",
    title: "Profiles",
    scope: "lsc",
    mode: "entries",
    core: true,
  },
  {
    type: "PermissionSet",
    folder: "permissionsets",
    suffix: "permissionset",
    title: "Permission sets",
    scope: "lsc",
    mode: "entries",
    core: true,
  },
  {
    type: "ApexTrigger",
    folder: "triggers",
    suffix: "trigger",
    title: "Apex triggers",
    scope: "lsc",
    mode: "ordered",
  },
  { type: "Flow", folder: "flows", suffix: "flow", title: "Flows", scope: "lsc", mode: "ordered" },
  {
    type: "ApexClass",
    folder: "classes",
    suffix: "cls",
    title: "Apex classes",
    scope: "broad",
    mode: "ordered",
  },
  {
    type: "ApexPage",
    folder: "pages",
    suffix: "page",
    title: "Visualforce pages",
    scope: "broad",
    mode: "ordered",
  },
  {
    type: "LightningComponentBundle",
    folder: "lwc",
    title: "Lightning web components",
    scope: "broad",
    mode: "ordered",
  },
  {
    type: "AuraDefinitionBundle",
    folder: "aura",
    title: "Aura components",
    scope: "broad",
    mode: "ordered",
  },
  {
    type: "CustomMetadata",
    folder: "customMetadata",
    suffix: "md",
    title: "Custom metadata records",
    scope: "broad",
    mode: "sorted",
  },
  {
    type: "CustomLabels",
    folder: "labels",
    suffix: "labels",
    title: "Custom labels",
    scope: "broad",
    mode: "sorted",
  },
  {
    type: "CustomPermission",
    folder: "customPermissions",
    suffix: "customPermission",
    title: "Custom permissions",
    scope: "broad",
    mode: "sorted",
  },
  {
    type: "GlobalValueSet",
    folder: "globalValueSets",
    suffix: "globalValueSet",
    title: "Global value sets",
    scope: "broad",
    mode: "ordered",
  },
  {
    type: "PermissionSetGroup",
    folder: "permissionsetgroups",
    suffix: "permissionsetgroup",
    title: "Permission set groups",
    scope: "broad",
    mode: "entries",
  },
  {
    type: "RemoteSiteSetting",
    folder: "remoteSiteSettings",
    suffix: "remoteSite",
    title: "Remote site settings",
    scope: "broad",
    mode: "sorted",
  },
  {
    type: "PathAssistant",
    folder: "pathAssistants",
    suffix: "pathAssistant",
    title: "Paths",
    scope: "broad",
    mode: "ordered",
  },
];

/** Parts of an object file compared on their own; what's left is the object itself. */
export const OBJECT_CHILDREN: {
  tag: string;
  type: string;
  title: string;
  mode: CompareMode;
  ipad?: boolean;
}[] = [
  { tag: "fields", type: "CustomField", title: "Fields", mode: "sorted" },
  { tag: "validationRules", type: "ValidationRule", title: "Validation rules", mode: "sorted" },
  { tag: "recordTypes", type: "RecordType", title: "Record types", mode: "sorted", ipad: true },
  {
    tag: "compactLayouts",
    type: "CompactLayout",
    title: "Compact layouts",
    mode: "ordered",
    ipad: true,
  },
  { tag: "listViews", type: "ListView", title: "List views", mode: "ordered", ipad: true },
  { tag: "webLinks", type: "WebLink", title: "Buttons and links", mode: "sorted" },
  { tag: "fieldSets", type: "FieldSet", title: "Field sets", mode: "ordered" },
  {
    tag: "businessProcesses",
    type: "BusinessProcess",
    title: "Business processes",
    mode: "ordered",
  },
];

/** Labels in `CustomLabels.labels` are compared one by one. */
export const LABEL_CHILD = { tag: "labels", type: "CustomLabel", title: "Custom labels" };

export function typesFor(scope: CompareScope): MetadataTypeDef[] {
  if (scope === "config") return [];
  return METADATA_TYPES.filter((t) => scope === "broad" || t.scope === "lsc");
}

export const typeDef = (type: string) => METADATA_TYPES.find((t) => t.type === type);

/** Most components read per side in Broad scope; the rest are left out with a note. */
export const BROAD_LIMIT = 10_000;
/** Members per retrieve after the first: small, since the Metadata API's time grows with the package. */
export const RETRIEVE_CHUNK = 300;
/** Retrieves run at once per org. */
export const RETRIEVE_CONCURRENCY = 3;

/** The type and member name of a file in a Metadata API format retrieve, or null for files not compared. */
export function memberOfPath(path: string): { def: MetadataTypeDef; fullName: string } | null {
  const [folder, ...rest] = path.split("/");
  const def = METADATA_TYPES.find((t) => t.folder === folder);
  if (!def || !rest.length) return null;
  if (!def.suffix) return { def, fullName: rest[0] };
  const file = rest.join("/");
  if (file.endsWith("-meta.xml")) {
    // Apex and Visualforce keep their settings beside the code; the code file is the item.
    return null;
  }
  const suffix = `.${def.suffix}`;
  if (!file.endsWith(suffix)) return null;
  return { def, fullName: file.slice(0, -suffix.length) };
}

/** Standard profiles' metadata names, mapped to the names Admin Console assignments use. */
export const STANDARD_PROFILE_NAMES: Record<string, string> = {
  Admin: "System Administrator",
  Standard: "Standard User",
  ReadOnly: "Read Only",
  SolutionManager: "Solution Manager",
  MarketingProfile: "Marketing User",
  ContractManager: "Contract Manager",
  StandardAul: "Standard Platform User",
};

export function profileDisplayName(fullName: string): string {
  let name = fullName;
  try {
    name = decodeURIComponent(fullName);
  } catch {
    // keep as is
  }
  return STANDARD_PROFILE_NAMES[name] ?? name;
}

/** LSC-named permission sets are always compared in LSC scope. */
export const LSC_PERMSET_RE = /life|lsc|sci|healthcloud|health_cloud/i;
