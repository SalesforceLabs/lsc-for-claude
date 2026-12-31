import { describe, it, expect } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { StreamChunk } from "../../../src-electron/llm/provider.js";
import { AnthropicProvider } from "../../../src-electron/llm/anthropic.js";
import { OpenAIProvider } from "../../../src-electron/llm/openai.js";
import { TokenSource } from "../../../src-electron/llm/token-source.js";

function recordingFetch() {
  const signals: Array<AbortSignal | undefined> = [];
  const fetch = async (_url: string, init?: RequestInit) => {
    signals.push(init?.signal ?? undefined);
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    return new Response("data: [DONE]\n\n", { status: 200 });
  };
  return { signals, fetch };
}

const base = { baseUrl: "https://gw.example.com", tokens: TokenSource.fixed("k"), authHeader: "x-api-key" as const, service: "gw" };

describe("abort signal", () => {
  it("reaches the Anthropic request", async () => {
    const { signals, fetch } = recordingFetch();
    const ctl = new AbortController();
    await new AnthropicProvider({ ...base, fetch }).chat("s", [{ role: "user", content: "hi" }], [], { signal: ctl.signal });
    // The request gets a signal that follows the caller's (it also carries the first-response timeout).
    expect(signals[0]?.aborted).toBe(false);
    ctl.abort();
    expect(signals[0]?.aborted).toBe(true);
  });

  it("reaches the OpenAI request", async () => {
    const { signals, fetch } = recordingFetch();
    const ctl = new AbortController();
    await new OpenAIProvider({ ...base, authHeader: "bearer", fetch }, "m").chat("s", [{ role: "user", content: "hi" }], [], { signal: ctl.signal });
    // The request gets a signal that follows the caller's (it also carries the first-response timeout).
    expect(signals[0]?.aborted).toBe(false);
    ctl.abort();
    expect(signals[0]?.aborted).toBe(true);
  });

  it("rethrows the abort itself, not a network message", async () => {
    const { fetch } = recordingFetch();
    const ctl = new AbortController();
    ctl.abort();
    await expect(
      new AnthropicProvider({ ...base, fetch }).chat("s", [{ role: "user", content: "hi" }], [], { signal: ctl.signal })
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("still sends a signal (for the first-response timeout) when none is given", async () => {
    const { signals, fetch } = recordingFetch();
    await new AnthropicProvider({ ...base, fetch }).chat("s", [{ role: "user", content: "hi" }], []);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[0]?.aborted).toBe(false);
  });
});

/** A local endpoint that starts a reply, then holds the stream open; `closed` resolves when the client hangs up. */
async function stallingEndpoint(events: string[]) {
  let hungUp!: () => void;
  const closed = new Promise<void>((resolve) => (hungUp = resolve));
  const server: Server = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of events) res.write(`data: ${event}\n\n`);
    res.on("close", hungUp);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}`, closed, stop: () => new Promise((r) => server.close(r)) };
}

describe("abort signal mid-reply", () => {
  it("cancels an Anthropic reply that is already streaming and closes the connection", async () => {
    const endpoint = await stallingEndpoint([
      JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 12, output_tokens: 1 } } }),
      JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
      JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Part" } }),
    ]);
    try {
      const ctl = new AbortController();
      const chunks: StreamChunk[] = [];
      const reply = new AnthropicProvider({ ...base, baseUrl: endpoint.baseUrl, fetch: globalThis.fetch }).chat(
        "s",
        [{ role: "user", content: "hi" }],
        [],
        { signal: ctl.signal },
        (chunk) => {
          chunks.push(chunk);
          if (chunk.type === "text_delta") ctl.abort();
        }
      );
      await expect(reply).rejects.toMatchObject({ name: "AbortError" });
      await endpoint.closed;
      expect(chunks.map((c) => c.type)).toEqual(["usage", "text_delta"]);
    } finally {
      await endpoint.stop();
    }
  });

  it("cancels an OpenAI-style reply that is already streaming and closes the connection", async () => {
    const endpoint = await stallingEndpoint([JSON.stringify({ choices: [{ delta: { content: "Part" } }] })]);
    try {
      const ctl = new AbortController();
      const reply = new OpenAIProvider(
        { ...base, baseUrl: endpoint.baseUrl, authHeader: "bearer", fetch: globalThis.fetch },
        "m"
      ).chat("s", [{ role: "user", content: "hi" }], [], { signal: ctl.signal }, (chunk) => {
        if (chunk.type === "text_delta") ctl.abort();
      });
      await expect(reply).rejects.toMatchObject({ name: "AbortError" });
      await endpoint.closed;
    } finally {
      await endpoint.stop();
    }
  });
});
