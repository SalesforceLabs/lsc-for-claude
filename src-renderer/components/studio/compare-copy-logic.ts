/**
 * Copy A → B on the compare page (pure): which rows can be copied, how a plan from
 * `studio_compare_fixes` becomes tray changes, and the words the confirm uses. The
 * plan's shape is a copy of `src/studio/compare/copy.ts` + `copy-read.ts`.
 */

import type { CompareItem } from "./compare-types";
import type { PendingChange } from "./changes";
import type { StudioFix } from "./types";

export interface CopyChange {
  key: string;
  fix: StudioFix;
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
export interface CopyResult {
  changes: CopyChange[];
  skipped: CopySkip[];
  notes: CopyNote[];
  /** The org B the plan was read against. */
  target: string;
  generatedAt: string;
}

/** The most rows one copy takes (the tool refuses more). */
export const MAX_COPY_ITEMS = 200;
export const METADATA_HINT = "Copying metadata isn't supported yet";
export const neverDeletes = (bLabel: string) => `Copying never deletes what only ${bLabel} has.`;

/** Admin Console configuration that differs: the rows Copy to B is offered on. */
export function isCopyable(item: CompareItem): boolean {
  return (
    item.group === "config" &&
    item.key.startsWith("config:") &&
    (item.status === "differs" || item.status === "onlyA")
  );
}

/** A metadata row that differs: shows the disabled hint instead of Copy. */
export const isMetadataRow = (item: CompareItem): boolean =>
  item.group === "metadata" && item.status !== "same" && item.status !== "notCompared";

/** The selected rows that can still be copied, in list order, at most `MAX_COPY_ITEMS`. */
export function copyKeys(items: CompareItem[], selected: ReadonlySet<string>): string[] {
  return items
    .filter((i) => selected.has(i.key) && isCopyable(i))
    .map((i) => i.key)
    .slice(0, MAX_COPY_ITEMS);
}

/** What the plan queues, for B's tray. */
export const toPending = (plan: CopyResult): PendingChange[] =>
  plan.changes.map((c) => ({ fix: c.fix, ...(c.affects ? { affects: c.affects } : {}) }));

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export const queuedText = (n: number, bLabel: string) =>
  `Queued ${plural(n, "change")} in ${bLabel}'s tray.`;

export const selectionText = (n: number) => `${plural(n, "row")} selected`;

export function confirmTitle(rows: number, bLabel: string): string {
  return `Copy ${plural(rows, "row")} to ${bLabel}`;
}

/** Nothing is written by the copy itself; it says so, and says what happens next. */
export function confirmIntro(bLabel: string): string {
  return `These become changes in ${bLabel}'s tray. Nothing is written until you review and apply them there.`;
}

export const productionText = (bLabel: string) =>
  `${bLabel} is a production org. Applying these there asks you to confirm that you want to change production.`;

export const queueLabel = (n: number) => `Queue ${plural(n, "change")}`;

export const nothingText = "Nothing here can be copied.";

const show = (v: unknown): string => {
  if (v === null || v === undefined || v === "") return "(empty)";
  const s = String(v);
  return s.length > 80 ? `${s.slice(0, 77)}…` : s;
};

/** One line of what a change does, under its label. */
export function changeDetail(fix: StudioFix): string {
  switch (fix.kind) {
    case "setConfigField":
      return `${show(fix.from)} → ${show(fix.to)}`;
    case "setActive":
      return fix.to ? "Off → On" : "On → Off";
    case "setProfileAssignments": {
      const added = fix.to.filter((p) => !fix.from.includes(p));
      return added.length ? `Adds ${added.join(", ")}` : "No profile changes";
    }
    case "createConfigRecord": {
      const n = fix.fields.length;
      return `New record, ${plural(n, "setting")}${fix.active ? "" : ", switched off"}`;
    }
    default:
      return "";
  }
}

/** The names the plan touches, for a one-line summary under the title. */
export function planSummary(plan: CopyResult): string {
  const parts = [
    plan.changes.length ? plural(plan.changes.length, "change") : "",
    plan.skipped.length ? `${plural(plan.skipped.length, "item")} left out` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : nothingText;
}
