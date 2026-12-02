/**
 * The symmetric compare of two sides (pure): each side is a list of comparable
 * items keyed the same way, and the result keeps only what differs, with counts
 * per section. A section that couldn't be read on a side is marked, and nothing
 * in it is called the same.
 */

import { lineDiff } from "../diff.js";
import { featureTitle } from "../drift-diff.js";
import type {
  CompareCounts,
  CompareField,
  CompareGroup,
  CompareItem,
  CompareSection,
  CompareStatus,
} from "./types.js";

/** One side's view of one item, ready to compare. */
export interface Comparable {
  key: string;
  group: CompareGroup;
  section: string;
  type: string;
  name: string;
  label?: string;
  featureId: string | null;
  /** The object it belongs to, when it has one (for LSC scope's filter). */
  object?: string | null;
  ipad?: boolean;
  managed?: boolean;
  modifiedAt?: string;
  modifiedBy?: string;
  /** Compared as named values (settings, permission entries, org facts). */
  values?: Record<string, string>;
  /** Compared as text (a metadata file), shown as a line diff. */
  text?: string;
  active?: boolean;
  assignments?: string[];
  /** Known on this side but its content couldn't be read. */
  unread?: string;
}

export interface SectionDef {
  id: string;
  title: string;
  group: CompareGroup;
  note?: string;
}

export interface SideRead {
  items: Comparable[];
  /** Section id → why it couldn't be read on this side. */
  errors: Record<string, string>;
}

export const MAX_FIELDS = 300;
export const MAX_LINES = 400;

/** A Salesforce record Id, 15 or 18 characters, with the key prefix's digit. */
const ID_RE = /\b[a-zA-Z0-9]{5}0(?:[a-zA-Z0-9]{12}|[a-zA-Z0-9]{9})\b/g;
/** Ids mix letters and digits; a run of one kind (a number, a word) isn't one. */
const looksLikeId = (s: string) => /[A-Za-z]/.test(s) && (s.match(/[0-9]/g)?.length ?? 0) >= 2;

export function maskIds(text: string): string {
  return text.replace(ID_RE, (m) => (looksLikeId(m) ? "<id>" : m));
}

const emptyCounts = (): CompareCounts => ({ onlyA: 0, onlyB: 0, differs: 0, same: 0 });

function diffValues(a: Record<string, string>, b: Record<string, string>) {
  const names = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  const fields: CompareField[] = [];
  let idsOnly = true;
  for (const name of names) {
    const x = a[name];
    const y = b[name];
    if ((x ?? "") === (y ?? "")) continue;
    if (x === undefined || y === undefined || maskIds(x) !== maskIds(y)) idsOnly = false;
    fields.push({ name, a: x, b: y });
  }
  return { fields, idsOnly: fields.length > 0 && idsOnly };
}

function compareOne(
  a: Comparable,
  b: Comparable
): Partial<CompareItem> & { status: CompareStatus } {
  if (a.unread || b.unread) return { status: "notCompared", note: a.unread ?? b.unread };
  const out: Partial<CompareItem> = {};
  let differs = false;
  let idsOnly = true;

  if (a.values || b.values) {
    const { fields, idsOnly: ids } = diffValues(a.values ?? {}, b.values ?? {});
    if (fields.length) {
      differs = true;
      idsOnly &&= ids;
      out.fields = fields.slice(0, MAX_FIELDS);
      if (fields.length > MAX_FIELDS) out.fieldsCut = fields.length - MAX_FIELDS;
    }
  }
  if (a.text !== undefined || b.text !== undefined) {
    const x = a.text ?? "";
    const y = b.text ?? "";
    if (x !== y) {
      differs = true;
      if (maskIds(x) !== maskIds(y)) idsOnly = false;
      const lines = lineDiff(x, y);
      out.lines = lines.slice(0, MAX_LINES);
      if (lines.length > MAX_LINES) out.linesCut = true;
    }
  }
  if (
    (a.active ?? null) !== (b.active ?? null) &&
    (a.active !== undefined || b.active !== undefined)
  ) {
    differs = true;
    idsOnly = false;
    out.active = { a: a.active, b: b.active };
  }
  if (a.assignments || b.assignments) {
    const sa = new Set(a.assignments ?? []);
    const sb = new Set(b.assignments ?? []);
    const onlyA = [...sa].filter((x) => !sb.has(x)).sort();
    const onlyB = [...sb].filter((x) => !sa.has(x)).sort();
    if (onlyA.length || onlyB.length) {
      differs = true;
      idsOnly = false;
      out.assignments = { onlyA, onlyB };
    }
  }
  if (!differs) return { status: "same" };
  if (idsOnly) {
    out.idsOnly = true;
    out.note =
      "Only record Ids differ. The orgs hold the same records under different Ids, so this is usually fine.";
  }
  return { status: "differs", ...out };
}

const stamp = (c?: Comparable) =>
  c && (c.modifiedAt || c.modifiedBy)
    ? { modifiedAt: c.modifiedAt, modifiedBy: c.modifiedBy }
    : undefined;

/** Compare A against B. Sections are reported in `defs` order; items by section, then name. */
export function compareSides(
  defs: SectionDef[],
  a: SideRead,
  b: SideRead
): { sections: CompareSection[]; items: CompareItem[]; counts: CompareCounts } {
  const byKey = (side: SideRead) => new Map(side.items.map((i) => [i.key, i]));
  const mapA = byKey(a);
  const mapB = byKey(b);
  const keys = [...new Set([...mapA.keys(), ...mapB.keys()])];

  const sections = new Map<string, CompareSection>();
  for (const d of defs) {
    const errA = a.errors[d.id];
    const errB = b.errors[d.id];
    const error =
      errA && errB
        ? `Couldn't read either org: ${errA}`
        : errA
          ? `Couldn't read org A: ${errA}`
          : errB
            ? `Couldn't read org B: ${errB}`
            : undefined;
    sections.set(d.id, { ...d, total: 0, counts: emptyCounts(), ...(error ? { error } : {}) });
  }

  const items: CompareItem[] = [];
  const counts = emptyCounts();
  for (const key of keys) {
    const x = mapA.get(key);
    const y = mapB.get(key);
    const base = (x ?? y)!;
    const section = sections.get(base.section);
    if (!section) continue;
    // A side that couldn't read the section can't say the item is missing.
    let status: CompareStatus;
    let rest: Partial<CompareItem> = {};
    if (x && y) ({ status, ...rest } = compareOne(x, y));
    else if (x) status = b.errors[base.section] ? "notCompared" : "onlyA";
    else status = a.errors[base.section] ? "notCompared" : "onlyB";

    section.total++;
    if (status !== "notCompared") {
      section.counts[status]++;
      counts[status]++;
    }
    if (status === "same") continue;
    const featureId = x?.featureId ?? y?.featureId ?? null;
    items.push({
      key,
      group: base.group,
      section: base.section,
      type: base.type,
      name: base.name,
      ...(base.label && base.label !== base.name ? { label: base.label } : {}),
      featureId,
      featureTitle: featureTitle(featureId),
      ...((x?.object ?? y?.object) ? { object: (x?.object ?? y?.object)! } : {}),
      status,
      ...(x?.ipad || y?.ipad ? { ipad: true } : {}),
      ...(x?.managed || y?.managed ? { managed: true } : {}),
      ...(x && !y && x.active !== undefined ? { active: { a: x.active } } : {}),
      ...(y && !x && y.active !== undefined ? { active: { b: y.active } } : {}),
      ...rest,
      ...(stamp(x) ? { a: stamp(x) } : {}),
      ...(stamp(y) ? { b: stamp(y) } : {}),
    });
  }

  const order = new Map(defs.map((d, i) => [d.id, i]));
  items.sort(
    (p, q) =>
      (order.get(p.section) ?? 0) - (order.get(q.section) ?? 0) || p.name.localeCompare(q.name)
  );
  return { sections: [...sections.values()], items, counts };
}
