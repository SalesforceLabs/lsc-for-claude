/**
 * Compare orgs, pure helpers: filtering and grouping the differences, the words
 * the page uses, the Markdown export and the question sent to Roz.
 */

import type {
  CompareCounts,
  CompareItem,
  CompareResult,
  CompareScope,
  CompareSection,
  CompareStatus,
  CompareStep,
} from "./compare-types";
import type { StatusTone } from "../ui/StatusIcon";
import { updatedAgo } from "../ui/updated-ago";

export type StatusFilter = "all" | "onlyA" | "onlyB" | "differs";

export interface CompareFilter {
  status: StatusFilter;
  /** Only items that reach LSC Mobile. */
  ipad: boolean;
  /** Hide items whose only differences are record Ids. */
  hideIdsOnly: boolean;
  hideManaged: boolean;
  search: string;
  /** One section, from the side list; null for every section. */
  section: string | null;
}

export const DEFAULT_FILTER: CompareFilter = {
  status: "all",
  ipad: false,
  hideIdsOnly: true,
  hideManaged: false,
  search: "",
  section: null,
};

export const SCOPE_LABEL: Record<CompareScope, string> = {
  config: "Configuration",
  lsc: "LSC metadata",
  broad: "Broad",
};

export const SCOPE_DETAIL: Record<CompareScope, string> = {
  config: "Org settings, packages, licenses and the Admin Console. Takes under a minute.",
  lsc: "Adds the objects, layouts, pages, actions, tabs, apps, profiles, flows and triggers LSC uses. Takes a few minutes.",
  broad:
    "Adds every custom object, Apex, components, labels and more, up to 10,000 components. Can take a long time.",
};

export function statusLabel(status: CompareStatus, a: string, b: string): string {
  switch (status) {
    case "onlyA":
      return `Only in ${a}`;
    case "onlyB":
      return `Only in ${b}`;
    case "differs":
      return "Different";
    case "notCompared":
      return "Not compared";
    default:
      return "Same";
  }
}

export function statusTone(status: CompareStatus): "error" | "warning" | "info" | "" {
  switch (status) {
    case "onlyA":
      return "info";
    case "onlyB":
      return "warning";
    case "differs":
      return "error";
    default:
      return "";
  }
}

export function matches(item: CompareItem, f: CompareFilter): boolean {
  if (f.section && item.section !== f.section) return false;
  if (f.status !== "all" && item.status !== f.status) return false;
  if (f.ipad && !item.ipad) return false;
  if (f.hideIdsOnly && item.idsOnly) return false;
  if (f.hideManaged && item.managed) return false;
  const q = f.search.trim().toLowerCase();
  if (q) {
    const hay =
      `${item.name} ${item.label ?? ""} ${item.type} ${item.featureTitle ?? ""}`.toLowerCase();
    if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
  }
  return true;
}

export function filterItems(items: CompareItem[], f: CompareFilter): CompareItem[] {
  return items.filter((i) => matches(i, f));
}

/** Counts for the status switch, under every filter but status itself. */
export function statusCounts(items: CompareItem[], f: CompareFilter): Record<StatusFilter, number> {
  const base = items.filter((i) => matches(i, { ...f, status: "all" }));
  return {
    all: base.length,
    onlyA: base.filter((i) => i.status === "onlyA").length,
    onlyB: base.filter((i) => i.status === "onlyB").length,
    differs: base.filter((i) => i.status === "differs").length,
  };
}

export interface SectionGroup {
  section: CompareSection;
  items: CompareItem[];
}

/** Filtered items under their sections, in the result's section order; empty sections left out. */
export function groupBySection(result: CompareResult, items: CompareItem[]): SectionGroup[] {
  const by = new Map<string, CompareItem[]>();
  for (const i of items) by.set(i.section, [...(by.get(i.section) ?? []), i]);
  return result.sections
    .filter((s) => by.has(s.id))
    .map((section) => ({ section, items: by.get(section.id)! }));
}

export interface ObjectGroup {
  /** Stable key for open / closed state. */
  key: string;
  object: string;
  items: CompareItem[];
  counts: { differs: number; onlyA: number; onlyB: number };
}

export type SectionEntry = { kind: "item"; item: CompareItem } | ({ kind: "object" } & ObjectGroup);

/**
 * A metadata section's rows with the items of one object folded into one entry
 * (Fields, Validation rules, Layouts…). An object with a single difference stays a
 * plain row; entries keep the order of each object's first item.
 */
export function entriesFor(section: CompareSection, items: CompareItem[]): SectionEntry[] {
  if (section.group !== "metadata") return items.map((item) => ({ kind: "item", item }));
  const byObject = new Map<string, CompareItem[]>();
  for (const i of items)
    if (i.object) {
      const k = i.object.toLowerCase();
      byObject.set(k, [...(byObject.get(k) ?? []), i]);
    }
  const out: SectionEntry[] = [];
  const done = new Set<string>();
  for (const item of items) {
    const k = item.object?.toLowerCase();
    const list = k ? byObject.get(k) : undefined;
    if (!k || !list || list.length < 2) {
      out.push({ kind: "item", item });
      continue;
    }
    if (done.has(k)) continue;
    done.add(k);
    const counts = { differs: 0, onlyA: 0, onlyB: 0 };
    for (const i of list) if (i.status in counts) counts[i.status as keyof typeof counts]++;
    out.push({
      kind: "object",
      key: `object:${section.id}:${k}`,
      object: item.object!,
      items: list,
      counts,
    });
  }
  return out;
}

/** "12 different · 20 only in A · 8 only in B", zero parts left out. */
export function groupSummary(counts: ObjectGroup["counts"], a = "A", b = "B"): string {
  return [
    counts.differs && `${counts.differs.toLocaleString("en-US")} different`,
    counts.onlyA && `${counts.onlyA.toLocaleString("en-US")} only in ${a}`,
    counts.onlyB && `${counts.onlyB.toLocaleString("en-US")} only in ${b}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** "Visit · 40 differences". */
export const groupTitle = (g: Pick<ObjectGroup, "object" | "items">) =>
  `${g.object} · ${plural(g.items.length, "difference")}`;

export const differences = (c: CompareCounts) => c.onlyA + c.onlyB + c.differs;

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export function summaryText(result: CompareResult): string {
  const n = differences(result.counts);
  const compared = n + result.counts.same;
  if (!n) return `No differences in the ${plural(compared, "item")} compared.`;
  return `${plural(n, "difference")} in ${plural(compared, "item")} compared: ${result.counts.differs.toLocaleString(
    "en-US"
  )} different, ${result.counts.onlyA.toLocaleString("en-US")} only in ${result.a.label}, ${result.counts.onlyB.toLocaleString(
    "en-US"
  )} only in ${result.b.label}.`;
}

/** Sections that couldn't be read on one side or both. */
export const sectionErrors = (result: CompareResult) => result.sections.filter((s) => s.error);

export function stepTone(step: CompareStep): StatusTone | "running" {
  switch (step.state) {
    case "done":
      return "pass";
    case "failed":
      return "error";
    case "running":
      return "running";
    default:
      return "skipped";
  }
}

export const stepsFor = (steps: CompareStep[], side: CompareStep["side"]) =>
  steps.filter((s) => s.side === side);

export function when(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/** "Changed Mar 3, 2026 by Ana" for one side, or "". */
/** "Compared 3 h ago", for a result that may be from an earlier app run. */
export function comparedAgo(iso: string, now = Date.now()): string {
  return updatedAgo(iso, now).replace(/^Updated/, "Compared");
}

export function stampText(stamp?: { modifiedAt?: string; modifiedBy?: string }): string {
  if (!stamp?.modifiedAt && !stamp?.modifiedBy) return "";
  return ["Changed", when(stamp.modifiedAt), stamp.modifiedBy ? `by ${stamp.modifiedBy}` : ""]
    .filter(Boolean)
    .join(" ");
}

export function activeText(active: CompareItem["active"], a: string, b: string): string {
  if (!active) return "";
  const word = (v?: boolean) => (v === undefined ? "missing" : v ? "active" : "inactive");
  return `${word(active.a)} in ${a}, ${word(active.b)} in ${b}`;
}

/** Rows a section shows in the Everything view before "Show all"; a picked section shows them all. */
export const SECTION_PREVIEW = 5;

const short = (v: string | undefined, max = 32) =>
  v === undefined || v === "" ? "not set" : v.length > max ? `${v.slice(0, max - 1)}…` : v;

/**
 * What differs, in a few words, for the row itself, so most rows needn't be opened:
 * "Licenses 10 → 25", "Version 1.2.0 → 1.3.0 · 1 more", "Active in A, inactive in B",
 * "4 lines differ". Empty for items in one org only (the pill says it).
 */
export function rowSummary(item: CompareItem): string {
  if (item.status !== "differs") return "";
  const parts: string[] = [];
  if (item.active && item.active.a !== item.active.b) {
    const t = activeText(item.active, "A", "B");
    parts.push(t[0].toUpperCase() + t.slice(1));
  }
  const fields = item.fields ?? [];
  const shown = fields.slice(0, parts.length ? 1 : 2);
  for (const f of shown) parts.push(`${f.name} ${short(f.a)} → ${short(f.b)}`);
  const more = fields.length - shown.length + (item.fieldsCut ?? 0);
  const assigned = (item.assignments?.onlyA.length ?? 0) + (item.assignments?.onlyB.length ?? 0);
  if (!parts.length && assigned)
    parts.push(`Assigned differently (${plural(assigned, "assignment")})`);
  else if (assigned) parts.push("assignments");
  if (!parts.length && item.lines?.length) {
    const n = item.lines.filter((l) => l.startsWith("- ") || l.startsWith("+ ")).length;
    parts.push(
      item.linesCut ? `${n}+ lines differ` : `${plural(n, "line")} differ${n === 1 ? "s" : ""}`
    );
  }
  if (more > 0) parts.push(`${more.toLocaleString("en-US")} more`);
  return parts.join(" · ");
}

function itemMarkdown(item: CompareItem, a: string, b: string): string[] {
  const out = [
    `- **${item.name}**${item.label ? ` (${item.label})` : ""}: ${statusLabel(item.status, a, b)}`,
  ];
  if (item.note) out.push(`  - ${item.note}`);
  const active = activeText(item.active, a, b);
  if (active) out.push(`  - ${active[0].toUpperCase()}${active.slice(1)}`);
  for (const f of item.fields ?? [])
    out.push(`  - ${f.name}: ${f.a ?? "(none)"} → ${f.b ?? "(none)"}`);
  if (item.fieldsCut) out.push(`  - …and ${plural(item.fieldsCut, "more field")}`);
  if (item.assignments?.onlyA.length)
    out.push(`  - Assigned only in ${a}: ${item.assignments.onlyA.join(", ")}`);
  if (item.assignments?.onlyB.length)
    out.push(`  - Assigned only in ${b}: ${item.assignments.onlyB.join(", ")}`);
  if (item.lines?.length)
    out.push("", "  ```diff", ...item.lines.map((l) => `  ${l}`), "  ```", "");
  return out;
}

/** The whole result as a Markdown report, filtered the way the page is. */
export function toMarkdown(result: CompareResult, items: CompareItem[] = result.items): string {
  const { a, b } = result;
  const out = [
    `# ${a.label} compared with ${b.label}`,
    "",
    `${SCOPE_LABEL[result.scope]} · ${new Date(result.generatedAt).toLocaleString("en-US")}`,
    "",
    summaryText(result),
    "",
    `- **A**: ${a.org}${a.name ? ` (${a.name})` : ""}${a.instanceUrl ? ` ${a.instanceUrl}` : ""}`,
    `- **B**: ${b.org}${b.name ? ` (${b.name})` : ""}${b.instanceUrl ? ` ${b.instanceUrl}` : ""}`,
  ];
  for (const n of result.notes) out.push(`- ${n}`);
  for (const s of sectionErrors(result)) out.push(`- ${s.title}: ${s.error}`);
  for (const g of groupBySection(result, items)) {
    out.push("", `## ${g.section.title}`, "");
    if (g.section.note) out.push(`_${g.section.note}_`, "");
    for (const i of g.items) out.push(...itemMarkdown(i, a.label, b.label));
  }
  return out.join("\n") + "\n";
}

/** What's sent to Roz from an item's **Ask Roz**: the item and both orgs, read-only framing. */
export function askPrompt(item: CompareItem, result: CompareResult): string {
  const { a, b } = result;
  const detail = itemMarkdown(item, a.label, b.label).join("\n");
  return [
    `I compared ${a.org} with ${b.org}. This ${item.type} differs:`,
    "",
    detail,
    "",
    `Something works in one org and not the other. Could this difference explain it, and what would I change to make ${b.label} match ${a.label}? Don't change anything yet.`,
  ].join("\n");
}

/** File name for the export: "compare-a-vs-b-2026-12-02.md". */
export function exportName(result: CompareResult): string {
  const slug = (s: string) =>
    s
      .replace(/[^\w.-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase();
  return `compare-${slug(result.a.org)}-vs-${slug(result.b.org)}-${result.generatedAt.slice(0, 10)}.md`;
}
