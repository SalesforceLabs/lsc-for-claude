import { describe, it, expect } from "vitest";
import { getModuleContent, getModuleFiles, getModuleList } from "../../../src/knowledge-loader.js";
import { MODULE_DOC_MAX, conceptDocs, moduleDocs } from "../../../src/tools/module-docs.js";
import { findSection, markdownHeadings, outlineLines } from "../../../src/knowledge-outline.js";

describe("markdown outline", () => {
  const doc = [
    "# Title",
    "intro",
    "## One",
    "text",
    "```bash",
    "# not a heading",
    "```",
    "### One A",
    "more",
    "## Two",
    "end",
  ].join("\n");

  it("finds headings outside code blocks, each ending at the next one of its level", () => {
    const hs = markdownHeadings(doc);
    expect(hs.map((h) => h.title)).toEqual(["Title", "One", "One A", "Two"]);
    const one = hs[1];
    expect(doc.slice(one.start, one.end)).toContain("### One A");
    expect(doc.slice(one.start, one.end)).not.toContain("## Two");
    expect(hs[0].end).toBe(doc.length);
  });

  it("lists sections without the document's own title", () => {
    expect(outlineLines(doc, 3)).toEqual([
      "- One (55 characters)",
      "  - One A (15 characters)",
      "- Two (10 characters)",
    ]);
  });

  it("matches a heading exactly, then by its start, then anywhere, ignoring case and punctuation", () => {
    expect(findSection(doc, "one a")?.title).toBe("One A");
    expect(findSection(doc, "ONE")?.title).toBe("One");
    expect(findSection(doc, "wo")?.title).toBe("Two");
    expect(findSection(doc, "three")).toBeNull();
  });
});

describe("get_lsc_module_docs answers", () => {
  it("returns a small module whole, as before", () => {
    const small = getModuleList().find(
      (m) => (getModuleContent(m.slug) ?? "").length < MODULE_DOC_MAX / 2
    )!;
    expect(moduleDocs(small.slug)?.text).toBe(getModuleContent(small.slug));
  });

  it("returns no answer for an unknown module or a path", () => {
    expect(moduleDocs("nope")).toBeNull();
    expect(moduleDocs("../guides")).toBeNull();
  });

  it("never returns more than the limit plus its note, for any module, file or section", () => {
    for (const m of getModuleList()) {
      const whole = moduleDocs(m.slug)!;
      expect(whole.text.length, m.slug).toBeLessThan(MODULE_DOC_MAX + 8_000);
      for (const f of getModuleFiles(m.slug)!) {
        expect(moduleDocs(m.slug, f.slug)!.text.length, f.slug).toBeLessThan(
          MODULE_DOC_MAX + 8_000
        );
      }
    }
  });

  it("offers Order Management as contents, and reads one file and one section of it", () => {
    const contents = moduleDocs("order-management")!.text;
    expect(contents).toContain("too long to read at once");
    expect(contents).toContain("`release-264-pricing`");
    expect(contents).toContain("Act 7 — Catalog, price books & pricing");

    const pricing = moduleDocs("order-management", "release-264-pricing")!;
    const file = getModuleFiles("order-management")!.find((f) => f.slug === "release-264-pricing")!;
    expect(pricing.file).toBe("release-264-pricing");
    expect(pricing.text).toContain(file.content);

    const big = "release-264-store-check-order-management-steel-thread-v6";
    expect(moduleDocs("order-management", big)!.text).toContain("Known limitations");
    const act = moduleDocs("order-management", big, "Known limitations")!;
    expect(act.notFound).toBeUndefined();
    expect(act.text).toMatch(/^# .*\n\n## Known limitations/);
    expect(act.text).not.toContain("## Failure playbook");
  });

  it("gives explain_lsc_concept the match and its file's contents, not a whole big module", () => {
    const hit = {
      module: "order-management",
      title: "Steel thread",
      excerpt: "...",
      section: "## Known limitations\n\nOffline pricing ...",
      source: "modules",
      sourceFile: "release-264-store-check-order-management-steel-thread-v6",
    };
    const text = conceptDocs(hit)!;
    expect(text.startsWith(hit.section)).toBe(true);
    expect(text).toContain("too long to read at once");
    expect(text.length).toBeLessThan(MODULE_DOC_MAX + 8_000);

    const small = getModuleList().find(
      (m) => (getModuleContent(m.slug) ?? "").length < MODULE_DOC_MAX / 2
    )!;
    const file = getModuleFiles(small.slug)![0];
    expect(conceptDocs({ ...hit, module: small.slug, sourceFile: file.slug })).toBe(
      getModuleContent(small.slug)
    );
  });

  it("finds a section without a file, and says when nothing matches", () => {
    expect(moduleDocs("order-management", undefined, "Known limitations")!.text).toContain(
      "## Known limitations"
    );
    const miss = moduleDocs("order-management", "release-264-pricing", "zzz no such heading")!;
    expect(miss.notFound).toBe(true);
    expect(miss.text).toContain("No heading");
    expect(moduleDocs("order-management", "no-such-file")!.text).toContain("has no file");
  });
});
