/**
 * Markdown headings and sections, so a long document can be offered as a table of contents and read
 * one section at a time (`get_lsc_module_docs`'s `file` / `section`) instead of all at once.
 */

export interface Heading {
  level: number;
  title: string;
  /** Offset of the heading line. */
  start: number;
  /** Offset where its section ends: the next heading of the same or a higher level, or the end. */
  end: number;
}

/** The document's headings, skipping `#` lines inside fenced code blocks (shell comments, etc.). */
export function markdownHeadings(text: string): Heading[] {
  const found: Array<Omit<Heading, "end">> = [];
  let fence: string | null = null;
  let offset = 0;
  for (const line of text.split("\n")) {
    const fenceMatch = /^\s{0,3}(```|~~~)/.exec(line);
    if (fenceMatch) {
      if (fence === null) fence = fenceMatch[1];
      else if (fenceMatch[1] === fence) fence = null;
    } else if (fence === null) {
      const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (m) found.push({ level: m[1].length, title: m[2].trim(), start: offset });
    }
    offset += line.length + 1;
  }
  return found.map((h, i) => {
    const next = found.slice(i + 1).find((n) => n.level <= h.level);
    return { ...h, end: next ? next.start : text.length };
  });
}

/** "12k characters" / "800 characters". */
export function sizeLabel(chars: number): string {
  return chars >= 1000 ? `${Math.round(chars / 1000)}k characters` : `${chars} characters`;
}

/**
 * The headings down to `maxLevel` as an indented list with each section's size. The document's own
 * top heading (a single `#` title) is left out, since the caller names the document.
 */
export function outlineLines(text: string, maxLevel: number, indent = ""): string[] {
  const headings = markdownHeadings(text);
  const ones = headings.filter((h) => h.level === 1);
  const skipTitle = ones.length === 1 && ones[0].start === headings[0]?.start ? ones[0] : null;
  const shown = headings.filter((h) => h !== skipTitle && h.level <= maxLevel);
  if (!shown.length) return [];
  const top = Math.min(...shown.map((h) => h.level));
  return shown.map(
    (h) => `${indent}${"  ".repeat(h.level - top)}- ${h.title} (${sizeLabel(h.end - h.start)})`
  );
}

const normalizeHeading = (s: string) =>
  s
    .toLowerCase()
    .replace(/[`*_]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** The section under the heading that best matches `query`: an exact title first, then one containing it. */
export function findSection(text: string, query: string): Heading | null {
  const q = normalizeHeading(query);
  if (!q) return null;
  const headings = markdownHeadings(text);
  return (
    headings.find((h) => normalizeHeading(h.title) === q) ??
    headings.find((h) => normalizeHeading(h.title).startsWith(q)) ??
    headings.find((h) => normalizeHeading(h.title).includes(q)) ??
    null
  );
}

/** Cut at a line break at or before `max`, with a note naming what was left out. */
export function cutAt(text: string, max: number): { text: string; cut: boolean } {
  if (text.length <= max) return { text, cut: false };
  const lastLine = text.lastIndexOf("\n", max);
  return { text: text.slice(0, lastLine > max * 0.8 ? lastLine : max), cut: true };
}
