/**
 * Compares the diagnose cause picker on two models: for a sample of known causes, sends one of
 * the cause's stored symptoms (and the eval's diagnosis messages) to `pickCauses` on each model
 * and reports how often each finds the cause, whether the two agree, tokens and time.
 *
 *   npx tsx scripts/chat-eval/picker-compare.ts [--a claude-sonnet-5-5] [--b claude-haiku-5-5]
 *        [--n 20] [--out file.json]
 *
 * Same model connection as run.ts (ANTHROPIC_API_KEY, else Claude Code's gateway). No org needed.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { parse as parseYaml } from "yaml";
import { createProvider, DEFAULT_CLAUDE_MODEL } from "../../src-electron/llm/create.js";
import type { LLMProvider, Usage } from "../../src-electron/llm/provider.js";
import {
  loadCauseTitles,
  pickCauses,
  pickerPrompt,
  PICK_MAX_TOKENS,
  PICK_TOOL_DEF,
  type CausePick,
} from "../../src-electron/engine/cause-picker.js";
import { costUnits } from "./score.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

interface Probe {
  text: string;
  /** The cause it was taken from, when there is one. */
  expected?: string;
}

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

/** Every `step`th cause with a symptom, so the sample spreads across the file's areas. */
function probes(n: number): Probe[] {
  const file = path.join(root, "knowledge/troubleshooting/known-causes.yaml");
  const causes = (
    parseYaml(fs.readFileSync(file, "utf-8")) as { causes: Array<Record<string, unknown>> }
  ).causes.filter((c) => Array.isArray(c.symptoms) && c.symptoms.length && !c.by_design);
  const step = Math.max(1, Math.floor(causes.length / n));
  const out: Probe[] = [];
  for (let i = 0; i < causes.length && out.length < n; i += step) {
    const s = causes[i].symptoms as string[];
    out.push({ text: s[s.length - 1], expected: causes[i].id as string });
  }
  const cases = parseYaml(
    fs.readFileSync(path.join(root, "scripts/chat-eval/cases.yaml"), "utf-8")
  ) as Array<{
    kind: string;
    messages: string[];
  }>;
  for (const c of cases) if (c.kind === "diagnosis") out.push({ text: c.messages[0] });
  return out;
}

function provider(): LLMProvider {
  return process.env.ANTHROPIC_API_KEY
    ? createProvider({ kind: "anthropic" } as never, undefined)
    : createProvider({ kind: "claude-code" } as never, undefined);
}

/** Counts each request's usage, as run.ts does. */
function metered(llm: LLMProvider, sink: Usage[]): LLMProvider {
  return new Proxy(llm, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver);
      if (prop !== "chat" || typeof v !== "function") return v;
      return async (...a: unknown[]) => {
        const reply = await (v as (...x: unknown[]) => Promise<{ usage?: Usage }>).apply(target, a);
        if (reply.usage) sink.push(reply.usage);
        return reply;
      };
    },
  });
}

interface Side {
  picks: CausePick[];
  ms: number;
  error?: string;
}

async function run(llm: LLMProvider, model: string, text: string): Promise<Side> {
  const t0 = Date.now();
  const picks = await pickCauses(llm, text, { model, timeoutMs: 30_000 });
  const side: Side = { picks, ms: Date.now() - t0 };
  // pickCauses gives [] on any failure; ask once more without it to see whether it was one.
  if (!picks.length) {
    try {
      await llm.chat(
        pickerPrompt(loadCauseTitles()),
        [{ role: "user", content: text }],
        [PICK_TOOL_DEF],
        {
          model,
          maxTokens: PICK_MAX_TOKENS,
          cache: true,
        }
      );
    } catch (e) {
      side.error = String(e).slice(0, 300);
    }
  }
  return side;
}

async function main() {
  const a = arg("a", DEFAULT_CLAUDE_MODEL);
  const b = arg("b", "claude-haiku-5-5");
  const n = Number(arg("n", "20"));
  const base = provider();
  const usage: Record<string, Usage[]> = { [a]: [], [b]: [] };
  const llmA = metered(base, usage[a]);
  const llmB = metered(base, usage[b]);
  const only = arg("only", "");
  const list = probes(n).filter((p, i) => !only || only.split(",").includes(String(i)));
  console.log(`${list.length} messages, ${a} vs ${b}`);

  const rows: Array<{ probe: Probe; a: Side; b: Side }> = [];
  // One at a time per model, the two models side by side: the first call writes each model's cache.
  for (const probe of list) {
    const [ra, rb] = await Promise.all([run(llmA, a, probe.text), run(llmB, b, probe.text)]);
    rows.push({ probe, a: ra, b: rb });
    const ids = (s: Side) =>
      s.picks.map((p) => `${p.id}${p.fit === "explains" ? "*" : ""}`).join(", ") || "-";
    console.log(`\n${probe.expected ?? "(eval)"}: ${probe.text.slice(0, 90)}`);
    console.log(`  A ${ra.ms}ms ${ids(ra)}`);
    console.log(`  B ${rb.ms}ms ${ids(rb)}`);
    for (const [k, s] of [
      ["A", ra],
      ["B", rb],
    ] as const)
      if (s.error) console.log(`  ${k} error: ${s.error}`);
  }

  const withExpected = rows.filter((r) => r.probe.expected);
  const found = (s: Side, id: string) => s.picks.some((p) => p.id === id);
  const top = (s: Side) => s.picks[0]?.id;
  const explains = (s: Side) =>
    new Set(s.picks.filter((p) => p.fit === "explains").map((p) => p.id));
  const sameTop = rows.filter((r) => top(r.a) === top(r.b)).length;
  const overlap = rows.filter(
    (r) => r.a.picks.some((p) => found(r.b, p.id)) || (!r.a.picks.length && !r.b.picks.length)
  ).length;
  const sameExplains = rows.filter((r) => {
    const x = explains(r.a);
    const y = explains(r.b);
    return x.size === y.size && [...x].every((id) => y.has(id));
  }).length;
  const median = (xs: number[]) => [...xs].sort((p, q) => p - q)[Math.floor(xs.length / 2)];
  const cost = (us: Usage[]) => Math.round(us.reduce((s, u) => s + costUnits(u), 0));

  console.log(
    `\nFound the cause it came from: A ${withExpected.filter((r) => found(r.a, r.probe.expected!)).length}/${withExpected.length}, B ${withExpected.filter((r) => found(r.b, r.probe.expected!)).length}/${withExpected.length}`
  );
  console.log(
    `Same first pick ${sameTop}/${rows.length}, any pick shared ${overlap}/${rows.length}, same "explains" set ${sameExplains}/${rows.length}`
  );
  console.log(
    `Median time: A ${median(rows.map((r) => r.a.ms))} ms, B ${median(rows.map((r) => r.b.ms))} ms`
  );
  console.log(
    `Cost (input-token equivalents): A ${cost(usage[a])}, B ${cost(usage[b])} (prices differ per model)`
  );

  const out = arg("out", "");
  if (out) fs.writeFileSync(out, JSON.stringify({ a, b, rows, usage }, null, 2));
}

void main();
