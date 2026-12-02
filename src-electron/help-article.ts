// Finds the Salesforce Help (or developer docs) article behind a guide citation, so the doc panel can show
// the real page instead of text extracted from the PDF. Guide sections are whole chapters of the PDF; the
// heading nearest the cited page names the article, and the public Salesforce docs search turns it into a URL.

/** The doc panel's webview session for Help articles (in memory; copied in ChatView.tsx). */
export const DOC_HELP_PARTITION = "doc-help";

const DOCS_SEARCH = "https://salesforce-docs-76258744c9d7.herokuapp.com/api/mcp";

/** Which docs collection each guide was published in. */
const COLLECTIONS: Record<string, string> = {
  "admin-guide": "admin/ind",
  "dev-guide": "developer/industries-health",
};

const DOC_HOSTS = new Set(["help.salesforce.com", "developer.salesforce.com"]);

/** An https page on help.salesforce.com or developer.salesforce.com. */
export function isDocsUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && DOC_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

// Kept equal to src/guide-headings.ts, which labels citations with the same heading.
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

type Chunk = { url?: string; metadata?: { title?: string } };

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** The result whose title is `title`, on a docs host. */
export function pickArticle(chunks: Chunk[], title: string): string | null {
  const want = norm(title);
  const hit = chunks.find(
    (c) => c.url && isDocsUrl(c.url) && norm(c.metadata?.title ?? "") === want
  );
  return hit?.url ?? null;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

async function search(fetchFn: Fetch, query: string, collection: string): Promise<Chunk[]> {
  const res = await fetchFn(DOCS_SEARCH, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "salesforce_docs_search", arguments: { query, collection, limit: 8 } },
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Docs search answered ${res.status}`);
  const raw = await res.text();
  // Answered as JSON, or as one server-sent event.
  const body = raw.trimStart().startsWith("{") ? raw : (/^data: (.*)$/m.exec(raw)?.[1] ?? "{}");
  const text = JSON.parse(body)?.result?.content?.[0]?.text;
  if (typeof text !== "string") throw new Error("Docs search gave no results");
  const chunks = JSON.parse(text)?.chunks;
  return Array.isArray(chunks) ? chunks : [];
}

const cache = new Map<string, string | null>();

/**
 * The article for a cited page: the one titled like the nearest heading, else the chapter's own article.
 * Null when neither is found; throws when the search can't be reached (offline), so that isn't cached.
 */
export async function findHelpArticle(
  fetchFn: Fetch,
  guide: {
    guideSlug: string;
    sectionTitle: string;
    content: string;
    startPage: number;
    page: number;
  }
): Promise<string | null> {
  const collection = COLLECTIONS[guide.guideSlug];
  if (!collection) return null;
  const heading = nearestHeading(guide.content, guide.page, guide.startPage);
  const key = `${guide.guideSlug}|${guide.sectionTitle}|${heading ?? ""}`;
  if (cache.has(key)) return cache.get(key)!;

  let url: string | null = null;
  if (heading && norm(heading) !== norm(guide.sectionTitle)) {
    url = pickArticle(await search(fetchFn, heading, collection), heading);
  }
  url ??= pickArticle(await search(fetchFn, guide.sectionTitle, collection), guide.sectionTitle);
  cache.set(key, url);
  return url;
}
