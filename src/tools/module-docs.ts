/**
 * `get_lsc_module_docs`' answer. A module's docs run to 1 MB (Order Management), and whatever a tool
 * returns stays in the conversation and is sent again on every later round, so a module over
 * `MODULE_DOC_MAX` comes back as a table of contents instead, and `file` / `section` read one part.
 * Modules under the limit come back whole, as before.
 */
import {
  getModuleContent,
  getModuleFiles,
  getModuleOverview,
  type ModuleFile,
  type SearchResult,
} from "../knowledge-loader.js";
import {
  cutAt,
  findSection,
  markdownHeadings,
  outlineLines,
  sizeLabel,
} from "../knowledge-outline.js";

/** About 10k tokens: the most one call returns. */
export const MODULE_DOC_MAX = 40_000;
/** An `_index.md` overview up to this size goes at the top of the contents. */
const OVERVIEW_MAX = 8_000;

export interface ModuleDocsAnswer {
  text: string;
  /** The file read, for its citation; absent for the whole module or its contents. */
  file?: string;
  notFound?: boolean;
}

const formatCount = (n: number) => n.toLocaleString("en-US");

function findFile(files: ModuleFile[], name: string): ModuleFile | undefined {
  const n = name.trim().replace(/\.md$/i, "").toLowerCase();
  return (
    files.find((f) => f.slug.toLowerCase() === n) ??
    files.find((f) => f.title.toLowerCase() === n) ??
    files.find((f) => f.slug.toLowerCase().includes(n))
  );
}

function moduleContents(module: string, title: string, files: ModuleFile[], total: number): string {
  const lines = [
    `# ${title}: contents`,
    "",
    `This module's documentation is ${formatCount(total)} characters, too long to read at once. ` +
      `Call \`get_lsc_module_docs\` again with \`file\` to read one file, or with \`file\` and \`section\` (a heading listed below) to read one part. ` +
      "`search_lsc_knowledge` finds passages across every module.",
  ];
  const overview = getModuleOverview(module);
  if (overview && overview.length <= OVERVIEW_MAX)
    lines.push("", "## Overview", "", overview.trim());
  lines.push("", "## Files", "");
  for (const f of files) {
    lines.push(`- \`${f.slug}\`: ${f.title} (${sizeLabel(f.content.length)})`);
    // Small files are read whole; their headings would only lengthen the list.
    if (f.content.length > MODULE_DOC_MAX / 4) lines.push(...outlineLines(f.content, 2, "  "));
  }
  return lines.join("\n");
}

function fileContents(f: ModuleFile): string {
  return [
    `# ${f.title}: contents`,
    "",
    `This file is ${formatCount(f.content.length)} characters, too long to read at once. ` +
      `Call \`get_lsc_module_docs\` again with this \`file\` and a \`section\` (a heading below) to read one part.`,
    "",
    ...outlineLines(f.content, 3),
  ].join("\n");
}

function readSection(f: ModuleFile, query: string): ModuleDocsAnswer {
  const h = findSection(f.content, query);
  if (!h) {
    return {
      file: f.slug,
      notFound: true,
      text: `No heading in \`${f.slug}\` matches "${query}". Its headings:\n\n${outlineLines(f.content, 3).join("\n")}`,
    };
  }
  const body = f.content.slice(h.start, h.end);
  const { text, cut } = cutAt(body, MODULE_DOC_MAX);
  if (!cut) return { file: f.slug, text: `# ${f.title}\n\n${text}` };
  const subs = markdownHeadings(body)
    .filter((s) => s.start > 0 && s.level <= h.level + 2)
    .map((s) => `${"  ".repeat(s.level - h.level - 1)}- ${s.title} (${sizeLabel(s.end - s.start)})`)
    .join("\n");
  return {
    file: f.slug,
    text:
      `# ${f.title}\n\n${text}\n\n[Section cut: the first ${formatCount(text.length)} of ${formatCount(body.length)} characters are shown. ` +
      `Read a smaller part with one of its headings as \`section\`:]\n${subs}`,
  };
}

export function moduleDocs(
  module: string,
  file?: string,
  sectionName?: string
): ModuleDocsAnswer | null {
  const files = getModuleFiles(module);
  if (!files) return null;
  const title = module
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

  if (!file && !sectionName) {
    const whole = getModuleContent(module) ?? "";
    if (whole.length <= MODULE_DOC_MAX) return { text: whole };
    return { text: moduleContents(module, title, files, whole.length) };
  }

  if (!file) {
    // A section with no file: the first file with a heading that matches.
    const hit = files.find((f) => findSection(f.content, sectionName!));
    if (hit) return readSection(hit, sectionName!);
    return {
      notFound: true,
      text: `No heading in ${title} matches "${sectionName}".\n\n${moduleContents(
        module,
        title,
        files,
        files.reduce((n, f) => n + f.content.length, 0)
      )}`,
    };
  }

  const f = findFile(files, file);
  if (!f) {
    return {
      notFound: true,
      text: `${title} has no file "${file}". Its files: ${files.map((x) => `\`${x.slug}\``).join(", ")}.`,
    };
  }
  if (sectionName) return readSection(f, sectionName);
  if (f.content.length <= MODULE_DOC_MAX)
    return { file: f.slug, text: `# ${f.title}\n\n${f.content}` };
  return { file: f.slug, text: fileContents(f) };
}

/**
 * `explain_lsc_concept`'s documentation for its top search result: the whole module when it fits, as
 * before; else the file the match is in; else the matching section and that file's contents.
 */
export function conceptDocs(hit: SearchResult): string | null {
  const whole = getModuleContent(hit.module);
  if (hit.source !== "modules" || !hit.sourceFile) return whole ?? hit.section ?? hit.excerpt;
  if (whole && whole.length <= MODULE_DOC_MAX) return whole;
  const more = `\n\n_The rest of this module: call \`get_lsc_module_docs\` with \`module: "${hit.module}"\` for its contents._`;
  const file = moduleDocs(hit.module, hit.sourceFile);
  const match = hit.section ?? hit.excerpt;
  if (!file || file.notFound) return match + more;
  const f = getModuleFiles(hit.module)?.find((x) => x.slug === hit.sourceFile);
  if (f && f.content.length <= MODULE_DOC_MAX) return file.text + more;
  return `${match}\n\n---\n\n${file.text}${more}`;
}
