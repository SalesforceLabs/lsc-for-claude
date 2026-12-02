// Article headings in the guides' section Markdown. Copied in src-electron/help-article.ts (the doc panel
// looks up the same heading the citation is labelled with); test/unit/guide-citations.test.ts keeps them equal.

/** Subheadings every article or object reference repeats; they name no article of their own. */
const GENERIC =
  /^(see also|description|properties|supported calls|associated objects|special access rules|usage|fields?|relationship name|refers to|details|examples?|example code|prerequisites|requirements|request|response|syntax|inputs|outputs|parameters)$/i;

/** A heading the PDF extract made out of a table cell or a wrapped sentence, not an article title. */
function isJunkHeading(title: string): boolean {
  return (
    title.length < 3 ||
    title.length > 90 ||
    GENERIC.test(title) ||
    / on page \d+$/.test(title) ||
    /^[a-z]/.test(title) ||
    /\s{3,}/.test(title) ||
    /[.:,;]$/.test(title)
  );
}

/** The last real `##` heading at or before `page` in a guide section, or null when the page comes before any. */
export function nearestHeading(content: string, page: number, startPage = 1): string | null {
  let current = startPage;
  let found: string | null = null;
  for (const line of content.split("\n")) {
    const marker = /^<!-- page:(\d+) -->/.exec(line);
    if (marker) {
      current = Number(marker[1]);
      if (current > page) break;
      continue;
    }
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading && !isJunkHeading(heading[1])) found = heading[1];
  }
  return found;
}
