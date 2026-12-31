import { describe, it, expect, vi } from "vitest";
import {
  ConversationEngine,
  MAX_TOOL_ROUNDS,
  STOPPED_TEXT,
  TOOL_BUDGET_SPENT_TEXT,
} from "../../../src-electron/engine/conversation.js";
import type { ContentBlock, Message, StreamChunk } from "../../../src-electron/llm/provider.js";
import { ORG_QUERY_LIMIT } from "../../../src-electron/engine/tool-budget.js";

type Reply = Message | ((messages: Message[]) => Message);

/** An LLM that answers from a script and records the history it was sent each round. */
function fakeLlm(replies: Reply[]) {
  const seen: Message[][] = [];
  return {
    seen,
    llm: {
      id: "fake",
      name: "Fake",
      validateCredentials: async () => true,
      chat: vi.fn(async (_sys: string, messages: Message[]) => {
        seen.push(structuredClone(messages));
        const next = replies.shift();
        if (!next) throw new Error("no more replies");
        return typeof next === "function" ? next(messages) : next;
      }),
    },
  };
}

const toolUse = (...ids: string[]): Message => ({
  role: "assistant",
  content: ids.map((id) => ({ type: "tool_use", id, name: "run_apex", input: {} }) as ContentBlock),
});
const text = (t: string): Message => ({ role: "assistant", content: [{ type: "text", text: t }] });

function callbacks() {
  return {
    onTextDelta: vi.fn(),
    onToolStart: vi.fn(),
    onToolRun: vi.fn(),
    onToolResult: vi.fn(),
    onToolEnd: vi.fn(),
    onComplete: vi.fn(),
    onError: vi.fn(),
  };
}

const readSkillTool = { name: "read_skill", description: "", input_schema: {} };
/** The engine refuses tools it didn't offer, so fixtures offer the ones their calls name. */
const offer = (name: string) => [{ name, description: "", input_schema: {} }];
const promptBuilder = {
  buildSystemPrompt: () => "sys",
  getCommandContent: () => null,
  readSkillTool: () => readSkillTool,
  readGuide: (name: string) => (name === "lsc-visit-management" ? "VISIT GUIDE" : null),
} as never;

/** What providers require: every tool_use answered by the very next (user) message. */
function expectValidHistory(messages: Message[]) {
  messages.forEach((m, i) => {
    if (m.role !== "assistant" || !Array.isArray(m.content)) return;
    const ids = (m.content as ContentBlock[]).filter((b) => b.type === "tool_use").map((b) => b.id);
    if (!ids.length) return;
    const next = messages[i + 1];
    expect(next?.role).toBe("user");
    const answered = (next.content as ContentBlock[])
      .filter((b) => b.type === "tool_result")
      .map((b) => b.tool_use_id);
    expect(answered.sort()).toEqual([...ids].sort());
  });
}

describe("ConversationEngine stopping mid-tool", () => {
  it("answers a call left waiting on an approval when the user sends a new message", async () => {
    const { llm, seen } = fakeLlm([toolUse("a", "b"), text("ok")]);
    let gateCalls = 0;
    const gateTool = vi.fn(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise<null>((resolve) => {
          gateCalls++;
          signal.addEventListener("abort", () => resolve(null));
        })
    );
    const mcp = {
      getTools: () => offer("run_apex"),
      callTool: vi.fn(async () => ({ content: [{ type: "text", text: "ran" }] })),
    };
    const engine = new ConversationEngine(llm as never, mcp as never, promptBuilder, null, {
      gateTool: gateTool as never,
    });
    engine.initialize();

    const first = engine.sendMessage("run two things", callbacks());
    await vi.waitFor(() => expect(gateCalls).toBe(1));
    const second = engine.sendMessage("never mind", callbacks());
    await Promise.all([first, second]);

    // The stopped run neither ran the tool nor wrote to the history after it was replaced.
    expect(mcp.callTool).not.toHaveBeenCalled();
    const sent = seen[1];
    expectValidHistory(sent);
    const stopped = sent[2].content as ContentBlock[];
    expect(
      stopped.every((b) => b.type === "tool_result" && b.is_error && b.content === STOPPED_TEXT)
    ).toBe(true);
    expect(sent.at(-1)).toEqual({ role: "user", content: "never mind" });
    expectValidHistory(engine.getMessages());
    expect(engine.getMessages().at(-1)).toEqual(text("ok"));
  });

  it("answers the open calls after Stop, before the next message", async () => {
    const { llm, seen } = fakeLlm([toolUse("a"), text("ok")]);
    let release!: () => void;
    const mcp = {
      getTools: () => offer("run_apex"),
      callTool: vi.fn(
        () =>
          new Promise<{ content: Array<{ type: string; text: string }> }>(
            (r) => (release = () => r({ content: [{ type: "text", text: "late" }] }))
          )
      ),
    };
    const engine = new ConversationEngine(llm as never, mcp as never, promptBuilder);
    engine.initialize();

    const first = engine.sendMessage("go", callbacks());
    await vi.waitFor(() => expect(mcp.callTool).toHaveBeenCalled());
    engine.abort();
    release(); // the tool answers after the stop
    await first;
    // Nothing from the stopped run was added once it stopped.
    expect(engine.getMessages().at(-1)).toEqual(toolUse("a"));

    await engine.sendMessage("again", callbacks());
    expectValidHistory(seen[1]);
    expect((seen[1][2].content as ContentBlock[])[0]).toMatchObject({
      tool_use_id: "a",
      content: STOPPED_TEXT,
    });
  });
});

describe("ConversationEngine preflight", () => {
  it("shows a failed preflight but doesn't give it to the model", async () => {
    const { llm, seen } = fakeLlm([text("ok")]);
    const mcp = {
      getTools: () => [],
      callTool: vi.fn(async () => ({
        content: [{ type: "text", text: "timed out" }],
        isError: true,
      })),
    };
    const cb = callbacks();
    const engine = new ConversationEngine(llm as never, mcp as never, promptBuilder, null, {
      preflight: async () => [{ name: "diagnose_lsc_issue", input: { symptom: "x" } }],
    });
    engine.initialize();
    await engine.sendMessage("sync failed", cb);

    expect(mcp.callTool).toHaveBeenCalledWith(
      "diagnose_lsc_issue",
      { symptom: "x" },
      { timeoutMs: 15_000 }
    );
    expect(cb.onToolResult).toHaveBeenCalledWith(
      expect.stringMatching(/^preflight_/),
      "timed out",
      true
    );
    expect(cb.onToolEnd).toHaveBeenCalledTimes(1);
    expect(seen[0]).toEqual([{ role: "user", content: "sync failed" }]);
  });

  it("gives a successful preflight to the model as a tool turn", async () => {
    const { llm, seen } = fakeLlm([text("ok")]);
    const mcp = {
      getTools: () => [],
      callTool: vi.fn(async () => ({ content: [{ type: "text", text: '{"items":[]}' }] })),
    };
    const engine = new ConversationEngine(llm as never, mcp as never, promptBuilder, null, {
      preflight: async () => [{ name: "diagnose_lsc_issue", input: { symptom: "x" } }],
    });
    engine.initialize();
    await engine.sendMessage("sync failed", callbacks());
    expect(seen[0]).toHaveLength(3);
    expectValidHistory(seen[0]);
  });
});

describe("ConversationEngine per-message tool limits", () => {
  const checks = (...ids: string[]): Message => ({
    role: "assistant",
    content: ids.map(
      (id) =>
        ({ type: "tool_use", id, name: "check_user_access", input: { user: id } }) as ContentBlock
    ),
  });

  it("refuses a third rep check in one message and allows checks again on the next", async () => {
    const { llm, seen } = fakeLlm([checks("a", "b", "c"), text("done"), checks("d"), text("done")]);
    const mcp = {
      getTools: () => offer("check_user_access"),
      callTool: vi.fn(async () => ({ content: [{ type: "text", text: "{}" }] })),
    };
    const engine = new ConversationEngine(llm as never, mcp as never, promptBuilder);
    engine.initialize();

    await engine.sendMessage("reps can't see the Samples tab", callbacks());
    expect(mcp.callTool).toHaveBeenCalledTimes(2);
    const results = seen[1].at(-1)!.content as ContentBlock[];
    expect(results.find((b) => b.tool_use_id === "c")).toMatchObject({
      is_error: true,
      content: expect.stringMatching(/Already checked 2 reps/),
    });
    expectValidHistory(seen[1]);

    await engine.sendMessage("check Carmen", callbacks());
    expect(mcp.callTool).toHaveBeenCalledTimes(3);
  });

  it("refuses org queries past the per-message limit before the gate, then answers", async () => {
    const soql = (n: number): Message => ({
      role: "assistant",
      content: Array.from(
        { length: n },
        (_, i) =>
          ({
            type: "tool_use",
            id: `q${i}`,
            name: "run_soql",
            input: { query: `SELECT Id FROM Quote LIMIT ${i + 1}` },
          }) as ContentBlock
      ),
    });
    const { llm, seen } = fakeLlm([soql(ORG_QUERY_LIMIT + 1), text("Likeliest cause is ...")]);
    const gateTool = vi.fn(async () => null);
    const mcp = {
      getTools: () => offer("run_soql"),
      callTool: vi.fn(async () => ({ content: [{ type: "text", text: "ran" }] })),
    };
    const engine = new ConversationEngine(llm as never, mcp as never, promptBuilder, null, {
      gateTool: gateTool as never,
    });
    engine.initialize();

    await engine.sendMessage("quotes don't lock", callbacks());
    expect(mcp.callTool).toHaveBeenCalledTimes(ORG_QUERY_LIMIT);
    expect(gateTool).toHaveBeenCalledTimes(ORG_QUERY_LIMIT);
    const results = seen[1].at(-1)!.content as ContentBlock[];
    expect(results.find((b) => b.tool_use_id === `q${ORG_QUERY_LIMIT}`)).toMatchObject({
      is_error: true,
      content: expect.stringMatching(/Answer the user now/),
    });
    expect(llm.chat).toHaveBeenCalledTimes(2);
    expectValidHistory(seen[1]);
  });

  it("refuses a tool the model wasn't offered without asking the gate", async () => {
    const invented: Message = {
      role: "assistant",
      content: [
        {
          type: "tool_use",
          id: "r",
          name: "read",
          input: { file_path: "/tmp/x.xml" },
        } as ContentBlock,
      ],
    };
    const { llm, seen } = fakeLlm([invented, text("ok")]);
    const gateTool = vi.fn(async () => null);
    const mcp = {
      getTools: () => [{ name: "run_soql", description: "", input_schema: {} }],
      callTool: vi.fn(async () => ({ content: [{ type: "text", text: "ran" }] })),
    };
    const engine = new ConversationEngine(llm as never, mcp as never, promptBuilder, null, {
      gateTool: gateTool as never,
    });
    engine.initialize();

    await engine.sendMessage("read the flow", callbacks());
    expect(gateTool).not.toHaveBeenCalled();
    expect(mcp.callTool).not.toHaveBeenCalled();
    const results = seen[1].at(-1)!.content as ContentBlock[];
    expect(results[0]).toMatchObject({
      is_error: true,
      content: expect.stringMatching(/no tool named read/),
    });
    expectValidHistory(seen[1]);
  });
});

describe("ConversationEngine read_skill", () => {
  const skillCall = (name: string): Message => ({
    role: "assistant",
    content: [{ type: "tool_use", id: "s", name: "read_skill", input: { name } } as ContentBlock],
  });

  it("offers the tool and answers it from disk, without the MCP server or the write gate", async () => {
    const { llm, seen } = fakeLlm([skillCall("lsc-visit-management"), text("ok")]);
    const gateTool = vi.fn(async () => null);
    const mcp = { getTools: () => [], callTool: vi.fn() };
    const engine = new ConversationEngine(llm as never, mcp as never, promptBuilder, null, {
      gateTool: gateTool as never,
    });
    engine.initialize();
    await engine.sendMessage("visits?", callbacks());

    expect((llm.chat.mock.calls[0] as unknown[])[2]).toContainEqual(readSkillTool);
    expect(mcp.callTool).not.toHaveBeenCalled();
    expect(gateTool).not.toHaveBeenCalled();
    expect((seen[1][2].content as ContentBlock[])[0]).toMatchObject({
      tool_use_id: "s",
      content: "VISIT GUIDE",
      is_error: false,
    });
  });

  it("answers an unknown name with an error the model can recover from", async () => {
    const { llm, seen } = fakeLlm([skillCall("nope"), text("ok")]);
    const mcp = { getTools: () => [], callTool: vi.fn() };
    const engine = new ConversationEngine(llm as never, mcp as never, promptBuilder);
    engine.initialize();
    await engine.sendMessage("hi", callbacks());
    expect((seen[1][2].content as ContentBlock[])[0]).toMatchObject({ is_error: true });
  });
});

describe("ConversationEngine ask_user", () => {
  const ask = (input: unknown): Message => ({
    role: "assistant",
    content: [{ type: "tool_use", id: "q", name: "ask_user", input } as ContentBlock],
  });

  it("offers the tool, answers it without the server or the gate, and ends the turn", async () => {
    const { llm, seen } = fakeLlm([
      ask({ question: "Which one?", options: [{ label: "A" }, { label: "B" }] }),
      text("ok"),
    ]);
    const gateTool = vi.fn(async () => null);
    const mcp = { getTools: () => [], callTool: vi.fn() };
    const engine = new ConversationEngine(llm as never, mcp as never, promptBuilder, null, {
      gateTool: gateTool as never,
    });
    engine.initialize();
    const cb = callbacks();
    await engine.sendMessage("distribute a deck", cb);

    expect((llm.chat.mock.calls[0] as unknown[])[2]).toContainEqual(
      expect.objectContaining({ name: "ask_user" })
    );
    expect(llm.chat).toHaveBeenCalledTimes(1); // no second round: the turn waits for the user
    expect(mcp.callTool).not.toHaveBeenCalled();
    expect(gateTool).not.toHaveBeenCalled();
    expect(cb.onComplete).toHaveBeenCalled();
    expectValidHistory(engine.getMessages());

    // The pick arrives as the next message and the model carries on.
    await engine.sendMessage("A", callbacks());
    expect(seen[1].at(-1)).toEqual({ role: "user", content: "A" });
    expectValidHistory(seen[1]);
  });

  it("sends a malformed question back as an error and keeps going", async () => {
    const { llm, seen } = fakeLlm([ask({ question: "Which one?", options: ["only"] }), text("ok")]);
    const mcp = { getTools: () => [], callTool: vi.fn() };
    const engine = new ConversationEngine(llm as never, mcp as never, promptBuilder);
    engine.initialize();
    await engine.sendMessage("hi", callbacks());
    expect(llm.chat).toHaveBeenCalledTimes(2);
    expect((seen[1][2].content as ContentBlock[])[0]).toMatchObject({ is_error: true });
  });
});

describe("ConversationEngine tool round limit", () => {
  const mcp = () => ({
    getTools: () => offer("run_apex"),
    callTool: vi.fn(async () => ({ content: [{ type: "text", text: "ran" }] })),
  });
  const rounds = () => Array.from({ length: MAX_TOOL_ROUNDS }, (_, i) => toolUse(`t${i}`));

  it("answers without tools once every round is used", async () => {
    const { llm, seen } = fakeLlm([...rounds(), text("Here is what I found.")]);
    const engine = new ConversationEngine(llm as never, mcp() as never, promptBuilder, null);
    engine.initialize();
    const cb = callbacks();
    await engine.sendMessage("why is my order stuck?", cb);

    expect(llm.chat).toHaveBeenCalledTimes(MAX_TOOL_ROUNDS + 1);
    expect(llm.chat.mock.calls.at(-1)?.[3]).toMatchObject({ toolChoice: "none" });
    expect(llm.chat.mock.calls[0][3]).not.toHaveProperty("toolChoice");
    const last = seen.at(-1)!.at(-1)!;
    expect(last.role).toBe("user");
    expect((last.content as ContentBlock[]).at(-1)).toEqual({
      type: "text",
      text: TOOL_BUDGET_SPENT_TEXT,
    });
    expect(cb.onError).not.toHaveBeenCalled();
    expect(cb.onComplete).toHaveBeenCalledWith(text("Here is what I found."));
    expectValidHistory(engine.getMessages());
    expect(engine.getMessages().at(-1)).toEqual(text("Here is what I found."));
  });

  it("drops tool calls the final round makes anyway and keeps its text", async () => {
    const stray: Message = {
      role: "assistant",
      content: [
        { type: "text", text: "Answer." },
        { type: "tool_use", id: "x", name: "run_apex", input: {} } as ContentBlock,
      ],
    };
    const { llm } = fakeLlm([...rounds(), stray]);
    const engine = new ConversationEngine(llm as never, mcp() as never, promptBuilder, null);
    engine.initialize();
    const cb = callbacks();
    await engine.sendMessage("go", cb);
    expect(cb.onComplete).toHaveBeenCalledWith(text("Answer."));
    expectValidHistory(engine.getMessages());
  });

  it("falls back to the limit error when the final round has no text or fails", async () => {
    for (const final of [
      toolUse("x"),
      () => {
        throw new Error("boom");
      },
    ]) {
      const { llm } = fakeLlm([...rounds(), final as never]);
      const engine = new ConversationEngine(llm as never, mcp() as never, promptBuilder, null);
      engine.initialize();
      const cb = callbacks();
      await engine.sendMessage("go", cb);
      expect(cb.onComplete).not.toHaveBeenCalled();
      expect(cb.onError).toHaveBeenCalledWith(
        expect.stringContaining(`Reached maximum tool call rounds (${MAX_TOOL_ROUNDS})`)
      );
      expectValidHistory(engine.getMessages());
    }
  });
});

describe("ConversationEngine prompt caching and usage", () => {
  const withUsage = (m: Message, inputTokens: number): Message => ({
    ...m,
    usage: { inputTokens, outputTokens: 5, cacheReadTokens: 1000, cacheWriteTokens: 0 },
  });
  const mcp = () => ({
    getTools: () => offer("run_apex"),
    callTool: vi.fn(async () => ({ content: [{ type: "text", text: "ran" }] })),
  });
  const callArgs = (llm: { chat: { mock: { calls: unknown[][] } } }, i = 0) =>
    llm.chat.mock.calls[i] as [string[], Message[], unknown, { cache?: boolean }];

  it("sends the shared prompt and the org part apart, with caching on", async () => {
    const { llm } = fakeLlm([text("ok")]);
    const engine = new ConversationEngine(llm as never, mcp() as never, promptBuilder);
    engine.initialize();
    await engine.sendMessage("hi", callbacks());
    const [system, , , config] = callArgs(llm);
    expect(system).toHaveLength(2);
    expect(system[0]).toBe("sys");
    expect(config.cache).toBe(true);
  });

  it("turns caching off with LSC_CHAT_CACHE=0", async () => {
    vi.stubEnv("LSC_CHAT_CACHE", "0");
    try {
      const { llm } = fakeLlm([text("ok")]);
      const engine = new ConversationEngine(llm as never, mcp() as never, promptBuilder);
      engine.initialize();
      await engine.sendMessage("hi", callbacks());
      expect(callArgs(llm)[3].cache).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reports usage per round and keeps it out of the history", async () => {
    const { llm, seen } = fakeLlm([withUsage(toolUse("a"), 100), withUsage(text("done"), 50)]);
    const engine = new ConversationEngine(llm as never, mcp() as never, promptBuilder);
    engine.initialize();
    const onUsage = vi.fn();
    await engine.sendMessage("run it", { ...callbacks(), onUsage });
    expect(onUsage.mock.calls.map(([r]) => [r.round, r.usage?.inputTokens])).toEqual([
      [0, 100],
      [1, 50],
    ]);
    expect(onUsage.mock.calls[0][0].ms).toBeGreaterThanOrEqual(0);
    for (const m of [...seen[1], ...engine.getMessages()]) expect(m).not.toHaveProperty("usage");
  });

  it("keeps running when recording usage throws", async () => {
    const { llm } = fakeLlm([withUsage(text("done"), 10)]);
    const engine = new ConversationEngine(llm as never, mcp() as never, promptBuilder);
    engine.initialize();
    const cb = {
      ...callbacks(),
      onUsage: () => {
        throw new Error("disk full");
      },
    };
    await engine.sendMessage("hi", cb);
    expect(cb.onComplete).toHaveBeenCalled();
    expect(cb.onError).not.toHaveBeenCalled();
  });

  /** An LLM whose one reply the test streams and settles by hand. */
  function heldLlm() {
    let onChunk!: (chunk: StreamChunk) => void;
    let settle!: { resolve: (m: Message) => void; reject: (e: Error) => void };
    const chat = vi.fn(
      (_s: unknown, _m: unknown, _t: unknown, _c: unknown, chunk: (c: StreamChunk) => void) =>
        new Promise<Message>((resolve, reject) => {
          onChunk = chunk;
          settle = { resolve, reject };
        })
    );
    return {
      llm: { id: "fake", name: "Fake", validateCredentials: async () => true, chat },
      stream: (c: StreamChunk) => onChunk(c),
      settle: () => settle,
    };
  }
  const partial = { inputTokens: 40, outputTokens: 3, cacheReadTokens: 900, cacheWriteTokens: 0 };

  it("records a reply that finishes after Stop as done, with all it used", async () => {
    const held = heldLlm();
    const engine = new ConversationEngine(held.llm as never, mcp() as never, promptBuilder);
    engine.initialize();
    const cb = { ...callbacks(), onUsage: vi.fn() };
    const run = engine.sendMessage("hi", cb);
    await vi.waitFor(() => expect(held.llm.chat).toHaveBeenCalled());
    held.stream({ type: "usage", usage: partial });
    engine.abort();
    held.settle().resolve(withUsage(text("late"), 70));
    await run;
    expect(cb.onUsage).toHaveBeenCalledTimes(1);
    expect(cb.onUsage.mock.calls[0][0]).toMatchObject({ round: 0, ended: "done", usage: { inputTokens: 70 } });
    expect(cb.onComplete).not.toHaveBeenCalled();
  });

  it("records a reply that breaks off as failed, with what its stream reported", async () => {
    const held = heldLlm();
    const engine = new ConversationEngine(held.llm as never, mcp() as never, promptBuilder);
    engine.initialize();
    const cb = { ...callbacks(), onUsage: vi.fn() };
    const run = engine.sendMessage("hi", cb);
    await vi.waitFor(() => expect(held.llm.chat).toHaveBeenCalled());
    held.stream({ type: "usage", usage: partial });
    held.stream({ type: "text_delta", text: "Part" });
    held.settle().reject(new Error("The reply broke off"));
    await run;
    expect(cb.onUsage).toHaveBeenCalledTimes(1);
    expect(cb.onUsage.mock.calls[0][0]).toMatchObject({ ended: "failed", usage: partial });
    expect(cb.onUsage.mock.calls[0][0].firstChunkMs).toBeGreaterThanOrEqual(0);
    expect(cb.onError).toHaveBeenCalledWith("The reply broke off");
    // Usage chunks are the engine's own; the text still streams.
    expect(cb.onTextDelta.mock.calls).toEqual([["Part"]]);
  });

  it("records a reply Stop cuts short as stopped, and one that fails before streaming with no counts", async () => {
    const held = heldLlm();
    const engine = new ConversationEngine(held.llm as never, mcp() as never, promptBuilder);
    engine.initialize();
    const cb = { ...callbacks(), onUsage: vi.fn() };
    const run = engine.sendMessage("hi", cb);
    await vi.waitFor(() => expect(held.llm.chat).toHaveBeenCalled());
    held.stream({ type: "usage", usage: partial });
    engine.abort();
    held.settle().reject(new Error("This operation was aborted"));
    await run;
    expect(cb.onUsage.mock.calls[0][0]).toMatchObject({ ended: "stopped", usage: partial });

    const again = { ...callbacks(), onUsage: vi.fn() };
    const second = engine.sendMessage("again", again);
    await vi.waitFor(() => expect(held.llm.chat).toHaveBeenCalledTimes(2));
    held.settle().reject(new Error("The gateway refused the request"));
    await second;
    expect(again.onUsage.mock.calls[0][0]).toMatchObject({ ended: "failed", usage: undefined });
    expect(again.onError).toHaveBeenCalledWith("The gateway refused the request");
  });
});

describe("ConversationEngine Stop cancels the model request", () => {
  const mcp = () => ({
    getTools: () => offer("run_apex"),
    callTool: vi.fn(async () => ({ content: [{ type: "text", text: "ran" }] })),
  });
  const partial = { inputTokens: 40, outputTokens: 3, cacheReadTokens: 900, cacheWriteTokens: 0 };

  /**
   * An LLM whose replies the test streams and settles by hand. With `honour`, a request rejects
   * with an AbortError when its signal fires, as Electron's net.fetch does mid-stream.
   */
  function cancellableLlm(honour = true) {
    let onChunk!: (chunk: StreamChunk) => void;
    let settle!: { resolve: (m: Message) => void; reject: (e: Error) => void };
    const chat = vi.fn(
      (_s: unknown, _m: unknown, _t: unknown, config: { signal?: AbortSignal }, chunk: (c: StreamChunk) => void) =>
        new Promise<Message>((resolve, reject) => {
          onChunk = chunk;
          settle = { resolve, reject };
          if (honour) {
            config.signal?.addEventListener(
              "abort",
              () => reject(new DOMException("This operation was aborted", "AbortError")),
              { once: true }
            );
          }
        })
    );
    return {
      llm: { id: "fake", name: "Fake", validateCredentials: async () => true, chat },
      stream: (c: StreamChunk) => onChunk(c),
      settle: () => settle,
      signal: (i = 0) => (chat.mock.calls[i][3] as { signal?: AbortSignal }).signal,
    };
  }

  it("gives each request a signal that Stop aborts", async () => {
    const held = cancellableLlm();
    const engine = new ConversationEngine(held.llm as never, mcp() as never, promptBuilder);
    engine.initialize();
    const run = engine.sendMessage("hi", callbacks());
    await vi.waitFor(() => expect(held.llm.chat).toHaveBeenCalled());
    expect(held.signal()).toBeInstanceOf(AbortSignal);
    expect(held.signal()?.aborted).toBe(false);
    engine.abort();
    expect(held.signal()?.aborted).toBe(true);
    await run;
  });

  it("ends a run Stop cancels mid-reply at once, with no error, recording what the stream reported", async () => {
    const held = cancellableLlm();
    const engine = new ConversationEngine(held.llm as never, mcp() as never, promptBuilder);
    engine.initialize();
    const cb = { ...callbacks(), onUsage: vi.fn() };
    const run = engine.sendMessage("hi", cb);
    await vi.waitFor(() => expect(held.llm.chat).toHaveBeenCalled());
    held.stream({ type: "usage", usage: partial });
    held.stream({ type: "text_delta", text: "Part" });
    engine.abort();
    // Settles without the reply ever arriving.
    await run;
    expect(engine.isRunning()).toBe(false);
    expect(cb.onError).not.toHaveBeenCalled();
    expect(cb.onComplete).not.toHaveBeenCalled();
    expect(cb.onTextDelta.mock.calls).toEqual([["Part"]]);
    expect(cb.onUsage).toHaveBeenCalledTimes(1);
    expect(cb.onUsage.mock.calls[0][0]).toMatchObject({ round: 0, ended: "stopped", usage: partial });
    expect(engine.getMessages().filter((m) => m.role === "assistant")).toEqual([]);
  });

  it("reports no error for a request that fails after Stop", async () => {
    const held = cancellableLlm(false);
    const engine = new ConversationEngine(held.llm as never, mcp() as never, promptBuilder);
    engine.initialize();
    const cb = { ...callbacks(), onUsage: vi.fn() };
    const run = engine.sendMessage("hi", cb);
    await vi.waitFor(() => expect(held.llm.chat).toHaveBeenCalled());
    engine.abort();
    held.settle().reject(new Error("The reply broke off"));
    await run;
    expect(cb.onError).not.toHaveBeenCalled();
    expect(cb.onUsage.mock.calls[0][0]).toMatchObject({ ended: "stopped" });
  });

  it("cancels the previous request when a new message replaces its run", async () => {
    const held = cancellableLlm();
    const engine = new ConversationEngine(held.llm as never, mcp() as never, promptBuilder);
    engine.initialize();
    const first = callbacks();
    const firstRun = engine.sendMessage("first", first);
    await vi.waitFor(() => expect(held.llm.chat).toHaveBeenCalledTimes(1));
    const second = callbacks();
    const secondRun = engine.sendMessage("second", second);
    expect(held.signal(0)?.aborted).toBe(true);
    await firstRun;
    await vi.waitFor(() => expect(held.llm.chat).toHaveBeenCalledTimes(2));
    expect(held.signal(1)?.aborted).toBe(false);
    held.settle().resolve(text("answer"));
    await secondRun;
    expect(first.onError).not.toHaveBeenCalled();
    expect(first.onComplete).not.toHaveBeenCalled();
    expect(second.onError).not.toHaveBeenCalled();
    expect(second.onComplete).toHaveBeenCalledWith(text("answer"));
  });
});
