/**
 * Chat eval: runs the cases in cases.yaml through the app's real chat engine (same system prompt,
 * tools, diagnose preflight and cause picker) against a Salesforce org, and reports for each case
 * whether the answer passed its checks, plus tokens, cache hits, rounds and time.
 *
 * Writes are never made: the eval's write gate answers every write the way Studio's tray does
 * ("queued"), so the model sees the same flow as in the app and nothing reaches the org.
 *
 *   npx tsx scripts/chat-eval/run.ts --org peter-lsc-260-trial [--only id,id] [--kind docs]
 *        [--model claude-sonnet-5-5] [--no-cache] [--repeat 2] [--concurrency 3] [--out file.json]
 *   npx tsx scripts/chat-eval/run.ts --list
 *   npx tsx scripts/chat-eval/run.ts --compare before.json after.json
 *   npx tsx scripts/chat-eval/run.ts --rescore run.json [run.json …]   (re-checks saved replies against edited cases; free)
 *
 * The model connection is ANTHROPIC_API_KEY when set, else Claude Code's gateway
 * (~/.claude/settings.json), as the app finds them. Every run costs real tokens.
 *
 * Needs `npm run bundle` (or the committed mcp-server/index.mjs) for the MCP server.
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { parse as parseYaml } from "yaml";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ConversationEngine, type RoundUsage } from "../../src-electron/engine/conversation.js";
import { PromptBuilder } from "../../src-electron/engine/prompt-builder.js";
import { diagnosePreflightWithPicks } from "../../src-electron/engine/diagnose-first.js";
import { pickCauses } from "../../src-electron/engine/cause-picker.js";
import { isWrite, describeWrite } from "../../src-electron/engine/write-gate.js";
import { createProvider, DEFAULT_CLAUDE_MODEL } from "../../src-electron/llm/create.js";
import type { LLMProvider, ToolDefinition, Usage } from "../../src-electron/llm/provider.js";
import { serverEnv, STUDIO_TOOL_PREFIX } from "../../src-electron/mcp/client.js";
import {
  compareRuns,
  rescore,
  scoreCase,
  summarize,
  type CaseResult,
  type EvalCase,
  type RunFile,
} from "./score.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

interface Args {
  org?: string;
  only?: string[];
  kind?: string;
  model?: string;
  cache: boolean;
  repeat: number;
  concurrency: number;
  out?: string;
  list: boolean;
  compare?: [string, string];
  rescore?: string[];
  cases: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    cache: true,
    repeat: 1,
    concurrency: 3,
    list: false,
    cases: path.join(ROOT, "scripts/chat-eval/cases.yaml"),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--org") args.org = next();
    else if (a === "--only")
      args.only = next()
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    else if (a === "--kind") args.kind = next();
    else if (a === "--model") args.model = next();
    else if (a === "--no-cache") args.cache = false;
    else if (a === "--repeat") args.repeat = Math.max(1, Number(next()) || 1);
    else if (a === "--concurrency") args.concurrency = Math.max(1, Number(next()) || 1);
    else if (a === "--out") args.out = next();
    else if (a === "--cases") args.cases = path.resolve(next());
    else if (a === "--list") args.list = true;
    else if (a === "--compare") args.compare = [next(), next()];
    else if (a === "--rescore") {
      args.rescore = argv.slice(i + 1);
      break;
    } else throw new Error(`Unknown option ${a}`);
  }
  return args;
}

function loadCases(file: string, args: Args): EvalCase[] {
  const all = parseYaml(fs.readFileSync(file, "utf-8")) as EvalCase[];
  const ids = new Set<string>();
  for (const c of all) {
    if (!c.id || !Array.isArray(c.messages) || !c.messages.length)
      throw new Error(`Case without id or messages: ${JSON.stringify(c)}`);
    if (ids.has(c.id)) throw new Error(`Duplicate case id ${c.id}`);
    ids.add(c.id);
    for (const p of [
      ...(c.expect?.text_all ?? []),
      ...(c.expect?.text_any ?? []),
      ...(c.expect?.text_none ?? []),
    ])
      new RegExp(p, "i");
  }
  return all.filter(
    (c) => (!args.only || args.only.includes(c.id)) && (!args.kind || c.kind === args.kind)
  );
}

function modelProvider(): { llm: LLMProvider; label: string } {
  if (process.env.ANTHROPIC_API_KEY) {
    return {
      llm: createProvider({ kind: "anthropic" } as never, undefined),
      label: "Anthropic API key",
    };
  }
  return {
    llm: createProvider({ kind: "claude-code" } as never, undefined),
    label: "Claude Code gateway",
  };
}

/** Wraps the provider to count every request's usage, the cause picker's included. */
function metered(llm: LLMProvider, sink: (u: Usage | undefined) => void): LLMProvider {
  return new Proxy(llm, {
    get(target, prop, receiver) {
      if (prop !== "chat") return Reflect.get(target, prop, receiver);
      return async (...a: Parameters<LLMProvider["chat"]>) => {
        const reply = await target.chat(...a);
        sink(reply.usage);
        return reply;
      };
    },
  });
}

async function startServer(org: string) {
  const script = [path.join(ROOT, "dist/index.js"), path.join(ROOT, "mcp-server/index.mjs")].find(
    (p) => fs.existsSync(p)
  );
  if (!script) throw new Error("No MCP server build: run `npm run build` or `npm run bundle`.");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [script],
    cwd: ROOT,
    env: serverEnv(process.env),
    stderr: "ignore",
  });
  const client = new Client({ name: "lsc-chat-eval", version: "0.1.0" }, { capabilities: {} });
  await client.connect(transport);
  const listed = await client.listTools();
  const tools: ToolDefinition[] = listed.tools
    .filter((t) => !t.name.startsWith(STUDIO_TOOL_PREFIX))
    .map((t) => ({
      name: t.name,
      description: t.description || "",
      input_schema: t.inputSchema as Record<string, unknown>,
    }));
  const set = await client.callTool({ name: "set_target_org", arguments: { org } });
  const setText = (set.content as Array<{ text?: string }>).map((c) => c.text ?? "").join("\n");
  if (set.isError || /^Failed|not found/i.test(setText))
    throw new Error(`set_target_org ${org}: ${setText}`);
  return {
    client,
    host: {
      getTools: () => tools,
      callTool: async (
        name: string,
        input: Record<string, unknown>,
        options?: { timeoutMs?: number }
      ) => {
        const r = await client.callTool(
          { name, arguments: input },
          undefined,
          options?.timeoutMs ? { timeout: options.timeoutMs } : undefined
        );
        return {
          content: (r.content as Array<{ type: string; text: string }>) ?? [],
          isError: r.isError as boolean | undefined,
        };
      },
    },
  };
}

async function runCase(
  c: EvalCase,
  ctx: { llm: LLMProvider; host: never; promptBuilder: PromptBuilder; org: string; model: string }
): Promise<CaseResult> {
  const pickerUsage: Usage[] = [];
  const pickerLlm = metered(ctx.llm, (u) => u && pickerUsage.push(u));
  const diagnosed = new Set<string>();
  const writes: string[] = [];
  const engine = new ConversationEngine(
    ctx.llm,
    ctx.host,
    ctx.promptBuilder,
    { ref: { username: ctx.org, label: ctx.org } },
    {
      preflight: (text, { model }) =>
        diagnosePreflightWithPicks(text, diagnosed, (t) =>
          pickCauses(pickerLlm, t, { model: model ?? ctx.model })
        ),
      gateTool: async ({ name, input }) => {
        if (!isWrite(name, input)) return null;
        writes.push(name);
        return {
          text: JSON.stringify({
            status: "queued",
            changes: [{ summary: describeWrite(name, input) }],
            note: "Waiting in Studio's tray; nothing has been written yet.",
          }),
          isError: false,
        };
      },
    }
  );
  engine.initialize();

  const tools: string[] = [];
  const rounds: RoundUsage[] = [];
  const errors: string[] = [];
  let text = "";
  const names = new Map<string, string>();
  const started = Date.now();
  let firstChunkMs: number | undefined;
  for (const [i, message] of c.messages.entries()) {
    const last = i === c.messages.length - 1;
    let turnText = "";
    const turnStart = Date.now();
    await engine.sendMessage(
      message,
      {
        onTextDelta: (t) => {
          if (last && firstChunkMs === undefined) firstChunkMs = Date.now() - turnStart;
          turnText += t;
        },
        onToolStart: (id, name) => {
          tools.push(name);
          names.set(id, name);
        },
        // The engine ends the turn on `ask_user`; its question and options are the reply the user sees.
        onToolRun: (id, input) => {
          if (!last || names.get(id) !== "ask_user") return;
          const options = Array.isArray(input.options)
            ? input.options.map((o) =>
                typeof o === "string" ? o : ((o as { label?: string })?.label ?? "")
              )
            : [];
          turnText += `\n\n[asked] ${String(input.question ?? "")} ${options.join(" | ")}`;
        },
        onToolResult: () => {},
        onToolEnd: () => {},
        onUsage: (r) => rounds.push(r),
        onComplete: () => {},
        onError: (e) => errors.push(e),
      },
      ctx.model
    );
    if (last) text = turnText;
  }
  return scoreCase(c, {
    tools,
    text,
    errors,
    writes,
    rounds,
    pickerUsage,
    ms: Date.now() - started,
    firstChunkMs,
  });
}

async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    })
  );
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.compare) {
    const [a, b] = args.compare.map((f) => JSON.parse(fs.readFileSync(f, "utf-8")) as RunFile);
    console.log(compareRuns(a, b));
    return;
  }
  const cases = loadCases(args.cases, args);
  if (args.rescore) {
    for (const f of args.rescore) {
      const file = rescore(JSON.parse(fs.readFileSync(f, "utf-8")) as RunFile, cases);
      fs.writeFileSync(f, JSON.stringify(file, null, 2));
      for (const r of file.results)
        console.log(
          `${r.passed ? "PASS" : "FAIL"} ${r.id}${r.failures.length ? `: ${r.failures.join("; ")}` : ""}`
        );
      console.log(`${path.basename(f)}: ${file.totals.line}\n`);
    }
    return;
  }
  if (args.list) {
    for (const c of cases) console.log(`${c.id.padEnd(26)} ${c.kind.padEnd(16)} ${c.messages[0]}`);
    console.log(`\n${cases.length} cases`);
    return;
  }
  if (!args.org) throw new Error("--org <alias> is required (the org the cases run against).");
  if (!cases.length) throw new Error("No cases match.");
  if (!args.cache) process.env.LSC_CHAT_CACHE = "0";

  const { llm, label } = modelProvider();
  const model = args.model ?? DEFAULT_CLAUDE_MODEL;
  console.log(
    `${cases.length} cases × ${args.repeat} on ${args.org}, ${model} via ${label}, caching ${args.cache ? "on" : "off"}`
  );
  const { client, host } = await startServer(args.org);
  const promptBuilder = new PromptBuilder(ROOT);

  const runs = Array.from({ length: args.repeat }, () => cases).flat();
  const results = await pool(runs, args.concurrency, async (c) => {
    try {
      const r = await runCase(c, {
        llm,
        host: host as never,
        promptBuilder,
        org: args.org!,
        model,
      });
      console.log(
        `${r.passed ? "PASS" : "FAIL"} ${c.id}${r.failures.length ? `: ${r.failures.join("; ")}` : ""}`
      );
      return r;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.log(`ERROR ${c.id}: ${message}`);
      return scoreCase(c, {
        tools: [],
        text: "",
        errors: [message],
        writes: [],
        rounds: [],
        pickerUsage: [],
        ms: 0,
      });
    }
  });
  await client.close();

  const file: RunFile = {
    startedAt: new Date().toISOString(),
    org: args.org,
    model,
    cache: args.cache,
    results,
    totals: summarize(results),
  };
  const out =
    args.out ??
    path.join(
      ROOT,
      "scripts/chat-eval/results",
      `${file.startedAt.replace(/[:.]/g, "-")}${args.cache ? "" : "-nocache"}.json`
    );
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(file, null, 2));
  console.log(`\n${file.totals.line}\nSaved ${path.relative(process.cwd(), out)}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
