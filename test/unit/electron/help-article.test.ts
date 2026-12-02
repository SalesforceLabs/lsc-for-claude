import { describe, expect, it } from "vitest";
import {
  findHelpArticle,
  isDocsUrl,
  nearestHeading,
  pickArticle,
} from "../../../src-electron/help-article";

const section = [
  "# Set Up Sample Management Features",
  "intro",
  "## Sample Inventory Management",
  "<!-- page:448 -->",
  "## See Also",
  "## delete them.                       • You can’t assign multiple",
  "<!-- page:450 -->",
  "## Sample Limit Templates",
  "<!-- page:452 -->",
  "## Monitor and Run Batch Jobs for Sample Limit Triggers",
].join("\n");

describe("nearestHeading", () => {
  it("takes the last real heading at or before the page", () => {
    expect(nearestHeading(section, 449, 447)).toBe("Sample Inventory Management");
    expect(nearestHeading(section, 450, 447)).toBe("Sample Limit Templates");
    expect(nearestHeading(section, 451, 447)).toBe("Sample Limit Templates");
    expect(nearestHeading(section, 480, 447)).toBe(
      "Monitor and Run Batch Jobs for Sample Limit Triggers"
    );
  });
  it("is null before any heading", () => {
    expect(nearestHeading("# Title\n<!-- page:3 -->\n## Later", 2, 2)).toBeNull();
  });
});

describe("pickArticle", () => {
  const chunks = [
    {
      url: "https://help.salesforce.com/s/articleView?id=ind.a.htm",
      metadata: { title: "Sample Limits Overview" },
    },
    { url: "https://evil.example.com/x", metadata: { title: "Sample Limit Templates" } },
    {
      url: "https://help.salesforce.com/s/articleView?id=ind.b.htm",
      metadata: { title: "Sample limit templates" },
    },
  ];
  it("matches the title, on a docs host only", () => {
    expect(pickArticle(chunks, "Sample Limit Templates")).toBe(
      "https://help.salesforce.com/s/articleView?id=ind.b.htm"
    );
    expect(pickArticle(chunks, "Something Else")).toBeNull();
  });
  it("knows the docs hosts", () => {
    expect(isDocsUrl("https://developer.salesforce.com/docs/x")).toBe(true);
    expect(isDocsUrl("http://help.salesforce.com/")).toBe(false);
    expect(isDocsUrl("https://help.salesforce.com.evil.io/")).toBe(false);
  });
});

describe("findHelpArticle", () => {
  const answer = (titles: Record<string, string>) => async (_u: string, init: RequestInit) => {
    const query = JSON.parse(String(init.body)).params.arguments.query as string;
    const chunks = titles[query] ? [{ url: titles[query], metadata: { title: query } }] : [];
    const text = JSON.stringify({ chunks });
    return new Response(
      `event: message\ndata: ${JSON.stringify({ result: { content: [{ text }] } })}\n\n`
    );
  };
  const guide = {
    guideSlug: "admin-guide",
    sectionTitle: "Set Up Sample Management Features",
    content: section,
    startPage: 447,
  };

  it("finds the nearest heading's article", async () => {
    const url = "https://help.salesforce.com/s/articleView?id=ind.lsc_sample_limit_templates.htm";
    expect(
      await findHelpArticle(answer({ "Sample Limit Templates": url }), { ...guide, page: 450 })
    ).toBe(url);
  });
  it("falls back to the chapter's article", async () => {
    const url = "https://help.salesforce.com/s/articleView?id=ind.lsc_samples_management.htm";
    const fetchFn = answer({ "Set Up Sample Management Features": url });
    expect(await findHelpArticle(fetchFn, { ...guide, page: 453 })).toBe(url);
  });
  it("finds nothing for an unknown guide", async () => {
    expect(
      await findHelpArticle(answer({}), { ...guide, guideSlug: "other", page: 450 })
    ).toBeNull();
  });
});
