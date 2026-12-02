/**
 * Org compare: what differs between two orgs (A, the selected org, and B, another
 * sf CLI connection) in org facts, LSC configuration and metadata. Read-only.
 * The renderer keeps a copy in `src-renderer/components/studio/compare-types.ts`,
 * kept equal by `test/unit/studio/compare.test.ts`.
 */

export type CompareScope = "config" | "lsc" | "broad";
export type CompareStatus = "onlyA" | "onlyB" | "differs" | "same" | "notCompared";
export type CompareGroup = "org" | "config" | "metadata";

export interface CompareField {
  name: string;
  /** Missing on that side when undefined. */
  a?: string;
  b?: string;
}

export interface CompareSideStamp {
  modifiedAt?: string;
  modifiedBy?: string;
}

export interface CompareItem {
  key: string;
  group: CompareGroup;
  /** The section it's counted in (`CompareSection.id`). */
  section: string;
  type: string;
  name: string;
  label?: string;
  featureId: string | null;
  featureTitle: string | null;
  /** The object it belongs to (fields, rules, layouts…), for grouping. */
  object?: string;
  status: CompareStatus;
  /** Reaches LSC Mobile (DB Schema, actions, UI Settings, layouts, Lightning pages, apps…). */
  ipad?: boolean;
  managed?: boolean;
  /** Every difference is a record Id — the orgs give the same records different Ids. */
  idsOnly?: boolean;
  fields?: CompareField[];
  /** More differing fields than `fields` holds. */
  fieldsCut?: number;
  active?: { a?: boolean; b?: boolean };
  assignments?: { onlyA: string[]; onlyB: string[] };
  /** Line diff of the item's file, A → B ("- " only in A, "+ " only in B). */
  lines?: string[];
  linesCut?: boolean;
  a?: CompareSideStamp;
  b?: CompareSideStamp;
  note?: string;
}

export interface CompareCounts {
  onlyA: number;
  onlyB: number;
  differs: number;
  same: number;
}

export interface CompareSection {
  id: string;
  title: string;
  group: CompareGroup;
  total: number;
  counts: CompareCounts;
  /** Couldn't be read on one side or both: nothing in it is reported as the same. */
  error?: string;
  note?: string;
}

export interface CompareSideInfo {
  org: string;
  label: string;
  /** The org's own Name (Organization.Name). */
  name?: string;
  instanceUrl?: string;
  orgId?: string;
  isSandbox?: boolean;
  orgType?: string;
  apiVersion?: string;
}

export interface CompareResult {
  a: CompareSideInfo;
  b: CompareSideInfo;
  scope: CompareScope;
  generatedAt: string;
  sections: CompareSection[];
  /** Everything that isn't the same. */
  items: CompareItem[];
  counts: CompareCounts;
  notes: string[];
}

export type CompareStepState = "waiting" | "running" | "done" | "failed";

export interface CompareStep {
  id: string;
  side: "a" | "b" | "both";
  label: string;
  state: CompareStepState;
  detail?: string;
}

export type CompareJobState = "running" | "done" | "failed" | "cancelled";

export interface CompareJobStatus {
  jobId: string;
  org: string;
  otherOrg: string;
  scope: CompareScope;
  state: CompareJobState;
  startedAt: string;
  finishedAt?: string;
  steps: CompareStep[];
  result?: CompareResult;
  error?: string;
}
