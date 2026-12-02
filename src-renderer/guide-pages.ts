/** A guide section's text cut at its `<!-- page:N -->` markers, each part with its PDF page. */
export function guidePages(content: string, startPage = 1): { page: number; text: string }[] {
  const parts = content.replace(/<!-- guide:[^>]*-->\n?/, "").split(/<!-- page:(\d+) -->/);
  const out = [{ page: startPage, text: parts[0] }];
  for (let i = 1; i < parts.length; i += 2) out.push({ page: Number(parts[i]), text: parts[i + 1] ?? "" });
  return out.filter((p) => p.text.trim());
}

export type GuideBlock = { kind: "text" | "layout"; text: string };

/**
 * A page's text in blocks: prose for Markdown, and "layout" blocks — tables and other text the PDF
 * extract lined up in columns with runs of spaces, which Markdown would run together — to show as is.
 */
export function guideBlocks(text: string): GuideBlock[] {
  const blocks: GuideBlock[] = [];
  for (const para of text.split(/\n[ \t]*\n/)) {
    const lines = para.split("\n").map((l) => l.trimEnd());
    if (!lines.some((l) => l.trim())) continue;
    const kind = lines.some((l) => /\S {3,}\S/.test(l)) ? "layout" : "text";
    const body = (kind === "text" ? unwrap(lines) : lines.join("\n")).replace(/^\n+|\n+$/g, "");
    const last = blocks[blocks.length - 1];
    if (last?.kind === kind) last.text += "\n\n" + body;
    else blocks.push({ kind, text: body });
  }
  return blocks;
}

/** The PDF wraps lines at the page width; a long line runs on into the next one, a short one (a heading) ends. */
const WRAPPED = 60;

function unwrap(lines: string[]): string {
  let out = "";
  lines.forEach((line, i) => {
    out += helpLink(line.trim());
    if (i < lines.length - 1) out += line.length >= WRAPPED && !/^[-*•]|^\d+\.\s/.test(lines[i + 1].trim()) ? " " : "\n";
  });
  return out;
}

/** "Salesforce Help: Title" lines were links in the PDF; the extract kept only the text, so link a Help search. */
function helpLink(line: string): string {
  const m = /^Salesforce Help: (.+)$/.exec(line);
  if (!m) return line;
  const q = encodeURIComponent(m[1].trim());
  return `[${line}](https://help.salesforce.com/s/search-result?language=en_US#q=${q}&t=allResultsTab)`;
}
