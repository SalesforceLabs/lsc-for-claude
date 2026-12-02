import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { parse as parseYaml } from "yaml";
import {
  checkExpect,
  compareRuns,
  costUnits,
  scoreCase,
  summarize,
  type EvalCase,
  type Observed,
} from "../../../scripts/chat-eval/score.js";
import { WRITE_TOOLS, READ_TOOLS } from "../../../src-electron/engine/write-gate.js";

const root = path.resolve(__dirname, "../../..");
const observed = (o: Partial<Observed>): Observed => ({
  tools: [],
  text: "",
  errors: [],
  writes: [],
  rounds: [],
  pickerUsage: [],
  ms: 1000,
  ...o,
});

describe("chat eval scoring", () => {
  const c: EvalCase = {
    id: "x",
    kind: "diagnosis",
    messages: ["hi"],
    expect: {
      tools_all: ["diagnose_lsc_issue"],
      tools_none: ["run_apex"],
      text_all: ["SystemModstamp"],
      text_any: ["publish", "regenerat"],
      text_none: ["omnistudio"],
    },
  };

  it("passes when every check holds", () => {
    const r = scoreCase(
      c,
      observed({
        tools: ["diagnose_lsc_issue"],
        text: "Set it to SystemModstamp, then regenerate the cache.",
      })
    );
    expect(r.failures).toEqual([]);
    expect(r.passed).toBe(true);
  });

  it("says which checks failed", () => {
    const r = scoreCase(c, observed({ tools: ["run_apex"], text: "Use an OmniStudio flow." }));
    expect(r.passed).toBe(false);
    expect(r.failures).toEqual([
      "didn't call diagnose_lsc_issue",
      "called run_apex",
      "reply lacks /SystemModstamp/",
      "reply matches none of /publish/ /regenerat/",
      "reply has /omnistudio/",
    ]);
  });

  it("adds chat rounds and picker requests into usage and cost", () => {
    const u = { inputTokens: 100, outputTokens: 10, cacheReadTokens: 1000, cacheWriteTokens: 40 };
    const r = scoreCase(
      { id: "y", kind: "docs", messages: ["hi"] },
      observed({
        text: "ok",
        rounds: [
          { round: 0, usage: u, ms: 1 },
          { round: 1, ms: 1 },
        ],
        pickerUsage: [u],
      })
    );
    expect(r.requests).toBe(3);
    expect(r.reported).toBe(2);
    expect(r.usage.cacheReadTokens).toBe(2000);
    expect(r.cost).toBe(Math.round(2 * costUnits(u)));
    expect(costUnits(u)).toBe(100 + 100 + 50 + 50);
  });

  it("summarizes and compares runs", () => {
    const u = { inputTokens: 100, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    const pass = scoreCase(
      { id: "a", kind: "k", messages: ["m"] },
      observed({ text: "ok", rounds: [{ round: 0, usage: u, ms: 1 }] })
    );
    const fail = scoreCase(
      { id: "a", kind: "k", messages: ["m"], expect: { text_all: ["nope"] } },
      observed({ text: "ok", rounds: [{ round: 0, usage: { ...u, inputTokens: 50 }, ms: 1 }] })
    );
    const before = {
      startedAt: "t1",
      org: "o",
      model: "m",
      cache: false,
      results: [pass],
      totals: summarize([pass]),
    };
    const after = {
      startedAt: "t2",
      org: "o",
      model: "m",
      cache: true,
      results: [fail],
      totals: summarize([fail]),
    };
    expect(before.totals.line).toContain("Passed 1/1");
    const report = compareRuns(before, after);
    expect(report).toContain("Passed  1/1 → 0/1");
    expect(report).toContain("a: 1/1 → 0/1 (reply lacks /nope/)");
    expect(report).toContain("100 → 50 (-50%)");
  });
});

describe("chat eval cases", () => {
  const cases = parseYaml(
    fs.readFileSync(path.join(root, "scripts/chat-eval/cases.yaml"), "utf-8")
  ) as EvalCase[];
  const tools = new Set([...WRITE_TOOLS, ...READ_TOOLS, "read_skill", "ask_user"]);

  it("have unique ids, messages and valid patterns", () => {
    expect(cases.length).toBeGreaterThanOrEqual(25);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    for (const c of cases) {
      expect(c.messages.length, c.id).toBeGreaterThan(0);
      const e = c.expect ?? {};
      for (const p of [...(e.text_all ?? []), ...(e.text_any ?? []), ...(e.text_none ?? [])])
        expect(() => new RegExp(p, "i"), c.id).not.toThrow();
    }
  });

  it("fail a wrong DB Schema field name used as a field, not one named as wrong", () => {
    const c = cases.find((x) => x.id === "doc-dbschema-fields")!;
    const run = (text: string) => checkExpect(c, { tools: [], text, errors: [] }).length === 0;
    expect(run("| `WhereSoql` | filter |\n| `SOQLFilterCondition` | filter |")).toBe(false);
    expect(
      run(
        "Set `WhereSoql`.\n- The wrong names people try are `SOQLFilterCondition` and `WebToMobileSync`."
      )
    ).toBe(true);
  });

  it("name only tools that exist", () => {
    for (const c of cases) {
      const e = c.expect ?? {};
      for (const t of [...(e.tools_all ?? []), ...(e.tools_any ?? []), ...(e.tools_none ?? [])])
        expect(tools.has(t), `${c.id}: ${t}`).toBe(true);
    }
  });
});
