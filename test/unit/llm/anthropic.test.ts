import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import {
  AnthropicProvider,
  addCacheBreakpoints,
  mergeAnthropicUsage,
  normalizeAnthropicUrl,
} from "../../../src-electron/llm/anthropic.js";
import type { HttpOptions } from "../../../src-electron/llm/http.js";
import type { StreamChunk } from "../../../src-electron/llm/provider.js";
import { TokenSource } from "../../../src-electron/llm/token-source.js";

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: Record<string, unknown>;
}

function stubFetch(responses: Array<{ status: number; body?: unknown; text?: string }>) {
  const calls: Call[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push({
      url,
      method: init?.method ?? "GET",
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const next = responses.shift()!;
    return new Response(next.text ?? JSON.stringify(next.body ?? {}), { status: next.status });
  };
  return { calls, fetch };
}

function options(overrides: Partial<HttpOptions>): HttpOptions {
  return {
    baseUrl: "https://gw.example.com",
    tokens: TokenSource.fixed("static"),
    authHeader: "x-api-key",
    service: "The gateway",
    ...overrides,
  };
}

function sse(events: unknown[]): string {
  return events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
}

describe("AnthropicProvider", () => {
  it("sends the helper's token and custom headers, and lists models", async () => {
    const { calls, fetch } = stubFetch([{ status: 200, body: { data: [{ id: "claude-sonnet-5-5" }, { id: "gpt-5" }] } }]);
    const provider = new AnthropicProvider(
      options({
        baseUrl: "https://gw.example.com/bedrock/",
        tokens: TokenSource.command("echo tok-1"),
        headers: { "x-client-id": "claude" },
        fetch,
      })
    );
    expect(await provider.listModels()).toEqual(["claude-sonnet-5-5", "gpt-5"]);
    expect(calls[0].url).toBe("https://gw.example.com/v1/models");
    expect(calls[0].headers).toMatchObject({ "x-api-key": "tok-1", "x-client-id": "claude", "anthropic-version": "2023-06-01" });
  });

  it("sends a bearer token when asked to", async () => {
    const { calls, fetch } = stubFetch([{ status: 200 }]);
    await new AnthropicProvider(options({ authHeader: "bearer", fetch })).probe("claude-haiku-5-5");
    expect(calls[0].headers.authorization).toBe("Bearer static");
    expect(calls[0].headers["x-api-key"]).toBeUndefined();
    expect(calls[0].body).toMatchObject({ model: "claude-haiku-5-5", max_tokens: 16 });
  });

  it("re-runs the token command and retries once after a 401", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-helper-"));
    const counter = path.join(dir, "n");
    // Prints tok-1, tok-2, … — one more each run.
    const helper = `n=$(cat '${counter}' 2>/dev/null || echo 0); n=$((n+1)); echo $n > '${counter}'; echo tok-$n`;
    const { calls, fetch } = stubFetch([{ status: 401 }, { status: 200 }]);
    const provider = new AnthropicProvider(options({ tokens: TokenSource.command(helper), fetch }));
    expect(await provider.validateCredentials()).toBe(true);
    expect(calls.map((c) => c.headers["x-api-key"])).toEqual(["tok-1", "tok-2"]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("doesn't retry a static token", async () => {
    const { calls, fetch } = stubFetch([{ status: 401 }]);
    expect(await new AnthropicProvider(options({ fetch })).validateCredentials()).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("explains a rejected key, and fails listModels on it instead of returning no list", async () => {
    const rejected = { status: 401, body: { error: { message: "invalid x-api-key" } } };
    const { fetch } = stubFetch([rejected, rejected]);
    const provider = new AnthropicProvider(options({ fetch }));
    await expect(provider.probe("claude-sonnet-5-5")).rejects.toThrow(
      /The gateway rejected the credentials \(HTTP 401\).*invalid x-api-key/
    );
    await expect(provider.listModels()).rejects.toThrow(/rejected the credentials/);
  });

  it("returns no list when the endpoint doesn't list models", async () => {
    const { fetch } = stubFetch([{ status: 404, text: "not found" }]);
    expect(await new AnthropicProvider(options({ fetch })).listModels()).toBeNull();
  });

  it("streams text and tool use into one message", async () => {
    const { calls, fetch } = stubFetch([
      {
        status: 200,
        text: sse([
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Checking" } },
          { type: "content_block_stop", index: 0 },
          { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "run_soql" } },
          { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"query":' } },
          { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '"SELECT Id FROM Account"}' } },
          { type: "content_block_stop", index: 1 },
          { type: "message_stop" },
        ]),
      },
    ]);
    const message = await new AnthropicProvider(options({ fetch })).chat(
      "system",
      [{ role: "user", content: "hi" }],
      [{ name: "run_soql", description: "Run SOQL", input_schema: { type: "object" } }],
      { model: "claude-opus-5-5" }
    );
    expect(calls[0].url).toBe("https://gw.example.com/v1/messages");
    expect(calls[0].body).toMatchObject({ model: "claude-opus-5-5", system: "system", stream: true });
    expect(message.content).toEqual([
      { type: "text", text: "Checking" },
      { type: "tool_use", id: "toolu_1", name: "run_soql", input: { query: "SELECT Id FROM Account" } },
    ]);
  });
});

describe("normalizeAnthropicUrl", () => {
  it("strips trailing slashes, /bedrock and /v1", () => {
    expect(normalizeAnthropicUrl(" https://gw.example.com/bedrock/ ")).toBe("https://gw.example.com");
    expect(normalizeAnthropicUrl("https://gw.example.com/v1")).toBe("https://gw.example.com");
  });
});

describe("usage", () => {
  it("reads input and cache counts from message_start and output from message_delta", async () => {
    const { fetch } = stubFetch([
      {
        status: 200,
        text: sse([
          {
            type: "message_start",
            message: { usage: { input_tokens: 12, output_tokens: 1, cache_read_input_tokens: 27000, cache_creation_input_tokens: 400 } },
          },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "OK" } },
          { type: "content_block_stop", index: 0 },
          { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 42 } },
          { type: "message_stop" },
        ]),
      },
    ]);
    const message = await new AnthropicProvider(options({ fetch })).chat("s", [{ role: "user", content: "hi" }], []);
    expect(message.usage).toEqual({ inputTokens: 12, outputTokens: 42, cacheReadTokens: 27000, cacheWriteTokens: 400 });
  });

  it("leaves usage out when the stream reports none", async () => {
    const { fetch } = stubFetch([
      {
        status: 200,
        text: sse([
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "OK" } },
          { type: "content_block_stop", index: 0 },
          { type: "message_stop" },
        ]),
      },
    ]);
    const message = await new AnthropicProvider(options({ fetch })).chat("s", [{ role: "user", content: "hi" }], []);
    expect(message.usage).toBeUndefined();
  });

  it("reports usage as chunks while streaming, so a reply that breaks off still says what it used", async () => {
    const { fetch } = stubFetch([
      {
        status: 200,
        text: sse([
          { type: "message_start", message: { usage: { input_tokens: 12, output_tokens: 1, cache_read_input_tokens: 300 } } },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Part" } },
          { type: "message_delta", delta: {}, usage: { output_tokens: 9 } },
          { type: "message_delta", delta: {}, usage: {} },
          { type: "error", error: { type: "overloaded_error", message: "Overloaded" } },
        ]),
      },
    ]);
    const chunks: StreamChunk[] = [];
    await expect(
      new AnthropicProvider(options({ fetch })).chat("s", [{ role: "user", content: "hi" }], [], {}, (c) => chunks.push(c))
    ).rejects.toThrow("Overloaded");
    expect(chunks.filter((c) => c.type === "usage").map((c) => c.usage)).toEqual([
      { inputTokens: 12, outputTokens: 1, cacheReadTokens: 300, cacheWriteTokens: 0 },
      { inputTokens: 12, outputTokens: 9, cacheReadTokens: 300, cacheWriteTokens: 0 },
    ]);
  });

  it("keeps the larger count when a gateway repeats counts as 0", () => {
    const start = mergeAnthropicUsage(undefined, { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 5 });
    expect(mergeAnthropicUsage(start, { input_tokens: 0, output_tokens: 30 })).toEqual({
      inputTokens: 10,
      outputTokens: 30,
      cacheReadTokens: 5,
      cacheWriteTokens: 0,
    });
    expect(mergeAnthropicUsage(start, {})).toBe(start);
    expect(mergeAnthropicUsage(start, undefined)).toBe(start);
  });
});

describe("addCacheBreakpoints with a system prompt in parts", () => {
  const body = (system: unknown) => ({
    system,
    tools: [{ name: "a" }, { name: "b" }],
    messages: [{ role: "user", content: "hi" }],
  });
  const marks = (b: Record<string, unknown>) => JSON.stringify(b).split('"cache_control"').length - 1;

  it("marks the shared first part, not the per-session last part", async () => {
    const { fetch, calls } = stubFetch([{ status: 200, text: sse([{ type: "message_stop" }]) }]);
    await new AnthropicProvider(options({ fetch })).chat(["shared", "org"], [{ role: "user", content: "hi" }], [
      { name: "t", description: "", input_schema: { type: "object" } },
    ], { cache: true });
    expect(calls[0].body!.system).toEqual([
      { type: "text", text: "shared", cache_control: { type: "ephemeral" } },
      { type: "text", text: "org" },
    ]);
    expect(marks(calls[0].body!)).toBe(3);
  });

  it("never uses more than 4 breakpoints", () => {
    const b = body(["a", "b", "c", "d", "e"].map((text) => ({ type: "text", text })));
    addCacheBreakpoints(b);
    expect(marks(b)).toBe(4);
    const one = body([{ type: "text", text: "only" }]);
    addCacheBreakpoints(one);
    expect((one.system as Array<Record<string, unknown>>)[0].cache_control).toEqual({ type: "ephemeral" });
  });

  it("drops empty parts", async () => {
    const { fetch, calls } = stubFetch([{ status: 200, text: sse([{ type: "message_stop" }]) }]);
    await new AnthropicProvider(options({ fetch })).chat(["shared", ""], [{ role: "user", content: "hi" }], []);
    expect(calls[0].body!.system).toEqual([{ type: "text", text: "shared" }]);
  });
});
