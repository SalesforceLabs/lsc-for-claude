import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PROJECT_ROOT, knowledgePath } from "../../src/knowledge-root.js";

describe("knowledgePath()", () => {
  it("is under the project root, beside package.json", () => {
    expect(existsSync(join(PROJECT_ROOT, "package.json"))).toBe(true);
    expect(knowledgePath("a", "b.yaml")).toBe(join(PROJECT_ROOT, "knowledge", "a", "b.yaml"));
  });

  it.each([
    ["troubleshooting", "known-causes.yaml"],
    ["validation-rules"],
    ["release-notes"],
    ["app-starters", "manifest.json"],
  ])("finds knowledge/%s", (...parts) => {
    expect(existsSync(knowledgePath(...parts))).toBe(true);
  });
});
