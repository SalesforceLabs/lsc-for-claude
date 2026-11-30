import { describe, it, expect, vi } from "vitest";
import {
  diagnose,
  diagnosisItems,
  formatDiagnosis,
  SUGGESTED_MATCH,
} from "../../../src/validation/diagnose.js";
import type { KnownCause } from "../../../src/validation/known-causes.js";
import type { RuleCheck, ValidationRule } from "../../../src/validation/rules-loader.js";
import type { CheckOutcome } from "../../../src/validation/rules-executor.js";

const check = (query: string): RuleCheck => ({ type: "tooling_soql", query, expect: "records.length == 0" });

const causes: KnownCause[] = [
  {
    id: "present",
    title: "Present cause",
    module: "test",
    symptoms: ["Something broke badly"],
    cause: "Line one\n  line two",
    fix: ["Fix it"],
    check: check("SELECT Id FROM Present"),
  },
  {
    id: "absent",
    title: "Absent cause",
    module: "test",
    symptoms: ["Something broke badly again"],
    cause: "Why",
    fix: ["Fix it"],
    check: check("SELECT Id FROM Absent"),
    check_scope: "Only org level",
  },
  {
    id: "gated",
    title: "Gated cause",
    module: "test",
    symptoms: ["Something broke badly once more"],
    cause: "Why",
    fix: ["Fix it"],
    check: check("SELECT Id FROM Gated"),
    applies_if: { type: "tooling_soql_count", query: "SELECT COUNT() FROM Handler", expect: "count > 0" },
  },
  {
    id: "by-design",
    title: "By design",
    module: "test",
    symptoms: ["Something broke badly by design"],
    cause: "Intended",
    fix: ["Explain"],
    by_design: true,
  },
  {
    id: "linked",
    title: "Linked cause",
    module: "test",
    symptoms: ["Linked rule symptom here"],
    cause: "Why",
    fix: ["Fix it"],
    rules: ["rule-x"],
  },
  {
    id: "by-design-linked",
    title: "Designed behavior",
    module: "test",
    symptoms: ["Waiting on the nightly refresh"],
    cause: "Intended",
    fix: ["Explain"],
    by_design: true,
    rules: ["rule-x"],
  },
];

const rules: ValidationRule[] = [
  {
    id: "rule-x",
    name: "Rule X",
    description: "Rule",
    category: "configuration",
    severity: "error",
    check: check("SELECT Id FROM RuleX"),
    symptoms: ["Linked rule symptom here"],
    resolution: { steps: ["Step"] },
  },
];

const outcomes: Record<string, CheckOutcome> = {
  "SELECT Id FROM Present": { passed: false, message: "found", details: { records: [{ DeveloperName: "DbSchema_Topic" }] } },
  "SELECT Id FROM Absent": { passed: true, message: "ok" },
  "SELECT COUNT() FROM Handler": { passed: false, message: "no handler" },
  "SELECT Id FROM Gated": { passed: false, message: "found" },
  "SELECT Id FROM RuleX": { passed: false, message: "rule failed" },
};
const run = vi.fn(async (c: RuleCheck) => outcomes[c.query!]);

describe("diagnose()", () => {
  it("runs the checks and puts what was found first", async () => {
    const d = await diagnose("Something broke badly", "org", { causes, rules, run });
    const byId = Object.fromEntries(d.findings.map((f) => [f.match.item.id, f]));
    expect(d.findings[0].match.item.id).toBe("present");
    expect(byId.present.status).toBe("found");
    expect(byId.absent.status).toBe("not-found");
    expect(byId.gated.status).toBe("not-found");
    expect(byId.gated.notApplicable).toBe(true);
    expect(byId["by-design"].status).toBe("no-check");
    expect(run).not.toHaveBeenCalledWith(expect.objectContaining({ query: "SELECT Id FROM Gated" }), "org");
  });

  it("doesn't count a failed linked rule as a by-design cause found", async () => {
    const d = await diagnose("Waiting on the nightly refresh", "org", { causes, rules, run });
    const f = d.findings.find((x) => x.match.item.id === "by-design-linked")!;
    expect(f.status).toBe("no-check");
    expect(f.failedRules.map((r) => r.rule.id)).toEqual(["rule-x"]);
    const text = formatDiagnosis(d);
    expect(text).toContain("This is how LSC works.");
    expect(text).toContain("Also in your org");
    expect(text).not.toContain("found in the org.");
    expect(diagnosisItems(d)[0]).toMatchObject({ status: "no-check", byDesign: true });
  });

  it("counts a failed linked rule as the cause found, and doesn't list the rule again", async () => {
    const d = await diagnose("Linked rule symptom here", "org", { causes, rules, run });
    expect(d.findings.map((f) => f.match.item.id)).toEqual(["linked"]);
    expect(d.findings[0].status).toBe("found");
    expect(d.findings[0].failedRules[0].rule.id).toBe("rule-x");
  });

  it("runs nothing without an org", async () => {
    run.mockClear();
    const d = await diagnose("Something broke badly", undefined, { causes, rules, run });
    expect(run).not.toHaveBeenCalled();
    expect(d.findings.find((f) => f.match.item.id === "present")?.status).toBe("unchecked");
  });
});

describe("diagnose() with causes the model suggested", () => {
  it("checks a suggested cause no wording matched and lists it as possible", async () => {
    const d = await diagnose("the weather is nice", "org", {
      causes,
      rules,
      run,
      suggested: ["present"],
    });
    expect(d.findings).toHaveLength(1);
    expect(d.findings[0]).toMatchObject({ possible: true, suggested: true, status: "found" });
    expect(d.findings[0].match.matched).toBe(SUGGESTED_MATCH);
    expect(diagnosisItems(d)[0]).toMatchObject({ id: "present", possible: true, suggested: true });
  });

  it("ignores unknown ids, repeats, and more than three", async () => {
    const d = await diagnose("the weather is nice", undefined, {
      causes,
      rules,
      run,
      suggested: ["nope", "absent", "absent", "present", "gated", "linked"],
    });
    // "nope" counts toward the three, so "linked" is never reached.
    expect(d.findings.map((f) => f.match.item.id)).toEqual(["absent", "present"]);
  });

  it("never puts a suggestion ahead of a word match, nor lists a match twice", async () => {
    const d = await diagnose("Something broke badly", undefined, {
      causes,
      rules,
      run,
      suggested: ["present", "linked"],
    });
    const ids = d.findings.map((f) => f.match.item.id);
    expect(ids.filter((id) => id === "present")).toHaveLength(1);
    expect(d.findings.find((f) => f.match.item.id === "present")?.suggested).toBeUndefined();
    const linked = d.findings.findIndex((f) => f.match.item.id === "linked");
    expect(d.findings.slice(0, linked).every((f) => !f.possible)).toBe(true);
  });

  it("puts the model's picks ahead of a weak word match the org shows", async () => {
    const weakCauses: KnownCause[] = [
      {
        ...causes[0],
        id: "weak-found",
        symptoms: ["unlock request approver territory field missing error on quoted order submit"],
      },
      { ...causes[1], id: "picked", symptoms: ["completely different wording entirely"] },
    ];
    const d = await diagnose("unlock request goes nowhere", "org", {
      causes: weakCauses,
      rules: [],
      run,
      suggested: ["picked"],
    });
    expect(d.findings.every((f) => f.possible)).toBe(true);
    expect(d.findings.map((f) => f.match.item.id)).toEqual(["picked", "weak-found"]);
    expect(d.findings[1].status).toBe("found");
  });

  it("says in the report that a suggestion matched no wording", async () => {
    const text = formatDiagnosis(
      await diagnose("the weather is nice", undefined, {
        causes,
        rules,
        run,
        suggested: ["absent"],
      })
    );
    expect(text).toContain("Suggested from the list of known causes");
  });
});

describe("formatDiagnosis()", () => {
  it("names the records to fix and keeps prose on one line", async () => {
    const text = formatDiagnosis(await diagnose("Something broke badly", "org", { causes, rules, run }));
    expect(text).toContain("1 of 4 possible causes found");
    expect(text).toContain("**Found in your org.**");
    expect(text).toContain("- DbSchema_Topic");
    expect(text).toContain("**Why:** Line one line two");
    expect(text).toContain("**This is how LSC works.**");
    expect(text).toContain("doesn't apply here");
    expect(text).toContain("_The check doesn't cover everything: Only org level_");
  });

  it("says what to try when nothing matches", async () => {
    const text = formatDiagnosis(await diagnose("the weather is nice", "org", { causes, rules, run }));
    expect(text).toContain("Nothing in the known causes or validation rules matches this.");
  });
});

describe("diagnosisItems()", () => {
  it("turns findings into plain data for Studio", async () => {
    const items = diagnosisItems(await diagnose("Something broke badly", "org", { causes, rules, run }));
    const byId = Object.fromEntries(items.map((i) => [i.id, i]));
    expect(byId.present).toMatchObject({ kind: "cause", status: "found", area: "test", why: "Line one line two", steps: ["Fix it"], records: ["DbSchema_Topic"] });
    expect(byId.absent).toMatchObject({ status: "not-found", records: [], checkScope: "Only org level" });
    expect(byId.gated.notApplicable).toBe(true);
    expect(byId["by-design"].byDesign).toBe(true);
  });

  it("carries failed linked rules", async () => {
    const [item] = diagnosisItems(await diagnose("Linked rule symptom here", "org", { causes, rules, run }));
    expect(item.failedRules).toEqual([{ id: "rule-x", name: "Rule X", message: "rule failed" }]);
  });
});

describe("possible causes", () => {
  const near: KnownCause = {
    id: "near",
    title: "Tier discount schedule has no effective dates",
    module: "test",
    symptoms: ["Volume tier discount not applied on the iPad"],
    cause: "Why",
    fix: ["Set the dates"],
  };
  const other: KnownCause = {
    id: "other",
    title: "Something unrelated",
    module: "test",
    symptoms: ["Quote PDF stays in progress"],
    cause: "Why",
    fix: ["Wait"],
  };
  const exact: KnownCause = { ...other, id: "exact", symptoms: ["tier discount is missing on the tablet"] };

  it("offers a weak match as a possible cause, never as an answer", async () => {
    const d = await diagnose("the tier discount is missing on the tablet", undefined, { causes: [near, other], rules: [] });
    expect(diagnosisItems(d).map((i) => [i.id, i.possible])).toEqual([["near", true]]);
    const text = formatDiagnosis(d);
    expect(text).toContain("Nothing matches this closely. 1 possible cause shares");
    expect(text).toContain("Treat it as a lead, not an answer.");
  });

  it("lists possible causes after the matches, under their own heading", async () => {
    const d = await diagnose("the tier discount is missing on the tablet today", undefined, { causes: [exact, near], rules: [] });
    expect(diagnosisItems(d).map((i) => [i.id, i.possible ?? false])).toEqual([
      ["exact", false],
      ["near", true],
    ]);
    const text = formatDiagnosis(d);
    expect(text).toContain("1 possible cause. Connect an org");
    expect(text.indexOf("## Possible causes (weaker match)")).toBeGreaterThan(text.indexOf("## Something unrelated"));
  });

  it("keeps a possible cause the org shows behind the matches, and says it is in the org", async () => {
    // Org checks look at the whole org, so they fire whatever the user typed: a weak lead the
    // org has is not the answer to this message.
    const checked: KnownCause = { ...near, check: check("SELECT Id FROM Near") };
    const run = vi.fn(async (): Promise<CheckOutcome> => ({ passed: false, message: "1 record", details: { records: [{ Name: "TS" }] } }));
    const d = await diagnose("the tier discount is missing on the tablet today", "org", { causes: [exact, checked], rules: [], run });
    expect(d.findings.map((f) => [f.match.item.id, f.status, f.possible ?? false])).toEqual([
      ["exact", "no-check", false],
      ["near", "found", true],
    ]);
    const text = formatDiagnosis(d);
    expect(text).toContain("Checked against org: none of the checkable causes below are present.");
    expect(text).toContain("1 of the weaker matches below is in the org too: a problem the org has, but maybe not this one.");
    expect(text.indexOf("## Possible causes (weaker match)")).toBeLessThan(text.indexOf("## Tier discount"));
  });

  it("says when only a possible cause is in the org, without calling it the cause", async () => {
    const checked: KnownCause = { ...near, check: check("SELECT Id FROM Near") };
    const run = vi.fn(async (): Promise<CheckOutcome> => ({ passed: false, message: "1 record", details: { records: [{ Name: "TS" }] } }));
    const d = await diagnose("the tier discount is missing on the tablet", "org", { causes: [checked, other], rules: [], run });
    expect(formatDiagnosis(d)).toContain(
      "Nothing matches this closely. 1 possible cause shares some of its words, and 1 is in org. That is a problem the org has; check it fits what the user sees before calling it the cause."
    );
  });

  it("offers nothing for an unrelated message", async () => {
    const d = await diagnose("the weather is nice", undefined, { causes: [near, other], rules: [] });
    expect(d.findings).toEqual([]);
  });
});
