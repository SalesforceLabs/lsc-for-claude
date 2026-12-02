import { describe, it, expect } from "vitest";
import { existsSync } from "fs";
import { join } from "path";
import { availablePdf, isContentsSection, searchGuides } from "../../src/guide-loader.js";
import { guideBlocks, guidePages } from "../../src-renderer/guide-pages.js";

const PDF = "administer_life_sciences_cloud_3-3-2026.pdf";

describe("guide citations", () => {
  it("offers a PDF only when it is in documentation/", () => {
    const onDisk = existsSync(join(__dirname, "..", "..", "documentation", PDF));
    expect(availablePdf(PDF)).toBe(onDisk ? PDF : "");
    expect(availablePdf("no-such-guide.pdf")).toBe("");
  });

  it("never cites the table of contents", () => {
    const toc = Array.from(
      { length: 20 },
      (_, i) => `Set Up Thing ${i} . . . . . . . . . . ${i * 10}`
    ).join("\n");
    expect(isContentsSection(toc)).toBe(true);
    expect(isContentsSection("Set up sample limits for each product.\nThen assign them.")).toBe(
      false
    );
    const results = searchGuides("Sample Management");
    expect(results.length).toBeGreaterThan(0);
    expect(results.some((r) => r.sectionSlug === "introduction")).toBe(false);
    expect(results.every((r) => !/^\d+$/.test(r.sectionTitle))).toBe(true);
  });

  it("cuts a section at its page markers", () => {
    const content =
      "<!-- guide:admin-guide section:x pages:4-6 -->\n# Title\n\nIntro\n<!-- page:5 -->\nFive\n<!-- page:6 -->\n\n";
    expect(guidePages(content, 4)).toEqual([
      { page: 4, text: "# Title\n\nIntro\n" },
      { page: 5, text: "\nFive\n" },
    ]);
  });

  it("keeps column-aligned text apart from prose", () => {
    const text =
      "Intro line one\nline two\n\nFeature        Where\nMobile App\n\nNotes    Here\n\nMore prose.";
    expect(guideBlocks(text)).toEqual([
      { kind: "text", text: "Intro line one\nline two" },
      { kind: "layout", text: "Feature        Where\nMobile App\n\nNotes    Here" },
      { kind: "text", text: "More prose." },
    ]);
  });

  it("rejoins the PDF's wrapped lines and links Salesforce Help titles", () => {
    const long =
      "Prepare for smoother and more efficient customer interactions with the highly customizable Account";
    const [b] = guideBlocks(
      `Account Summarization\n${long}\nSummarization solution.\nSalesforce Help: Build a Formula Field`
    );
    expect(b.text).toBe(
      `Account Summarization\n${long} Summarization solution.\n` +
        "[Salesforce Help: Build a Formula Field](https://help.salesforce.com/s/search-result?language=en_US#q=Build%20a%20Formula%20Field&t=allResultsTab)"
    );
  });
});

describe("citation headings", () => {
  it("label citations with the same heading the doc panel looks up", async () => {
    const { readFileSync } = await import("fs");
    const { join } = await import("path");
    const { nearestHeading: label } = await import("../../src/guide-headings");
    const { nearestHeading: lookup } = await import("../../src-electron/help-article");
    const root = join(__dirname, "../../knowledge/guides");
    let checked = 0;
    for (const guide of ["admin-guide", "dev-guide"]) {
      const manifest = JSON.parse(readFileSync(join(root, guide, "_manifest.json"), "utf8"));
      for (const s of manifest.sections) {
        const content = readFileSync(join(root, guide, s.file), "utf8");
        for (let page = s.startPage; page <= s.endPage; page += 7) {
          expect(label(content, page, s.startPage)).toBe(lookup(content, page, s.startPage));
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});
