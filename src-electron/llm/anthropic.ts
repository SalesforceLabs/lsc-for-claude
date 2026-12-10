import {
  LLMProvider,
  Message,
  ToolDefinition,
  LLMProviderConfig,
  StreamChunk,
  ContentBlock,
  SystemPrompt,
  Usage,
} from "./provider.js";
import { isAuthError } from "./errors.js";
import { FIRST_RESPONSE_TIMEOUT_MS, apiFetch, HttpOptions, sseData } from "./http.js";

const DEFAULT_MODEL = "claude-sonnet-5-5";
const DEFAULT_MAX_TOKENS = 8192;

/**
 * Anthropic Messages API — api.anthropic.com with a personal key, or any gateway
 * that serves the same API at /v1/messages (the Salesforce AI Model Gateway, a
 * company's own gateway).
 */
export class AnthropicProvider implements LLMProvider {
  id = "anthropic";
  name: string;
  private options: HttpOptions;

  constructor(options: HttpOptions) {
    this.options = { ...options, baseUrl: normalizeAnthropicUrl(options.baseUrl) };
    this.name = options.service;
  }

  async validateCredentials(): Promise<boolean> {
    try {
      await this.probe(DEFAULT_MODEL);
      return true;
    } catch {
      return false;
    }
  }

  /** Send a tiny message to `model`; throws a readable error when that fails. */
  async probe(model: string): Promise<void> {
    await this.post({ model, max_tokens: 16, messages: [{ role: "user", content: "hi" }] }, model);
  }

  /** Model ids the endpoint serves, or null if it doesn't list them; throws when the credentials are rejected. */
  async listModels(): Promise<string[] | null> {
    try {
      const res = await apiFetch(this.options, "anthropic", "/v1/models", {
        headers: VERSION_HEADER,
      });
      const data = (await res.json()) as { data?: Array<{ id?: unknown }> };
      return (data.data ?? [])
        .map((m) => m.id)
        .filter((id): id is string => typeof id === "string");
    } catch (error) {
      // Rejected credentials fail the connection; anything else just means no list.
      if (isAuthError(error)) throw error;
      return null;
    }
  }

  async chat(
    systemPrompt: SystemPrompt,
    messages: Message[],
    tools: ToolDefinition[],
    config?: LLMProviderConfig,
    onChunk?: (chunk: StreamChunk) => void
  ): Promise<Message> {
    const model = config?.model ?? DEFAULT_MODEL;
    const maxTokens = config?.maxTokens ?? DEFAULT_MAX_TOKENS;

    const body: Record<string, unknown> = {
      model,
      max_tokens: maxTokens,
      system:
        typeof systemPrompt === "string"
          ? systemPrompt
          : systemPrompt.filter(Boolean).map((text) => ({ type: "text", text })),
      messages: messages.map((m) => ({
        role: m.role === "system" ? "user" : m.role,
        content: m.content,
      })),
      stream: true,
    };

    if (tools.length > 0) {
      body.tools = tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.input_schema,
      }));
      if (config?.toolChoice === "none") body.tool_choice = { type: "none" };
    }

    if (config?.temperature !== undefined) {
      body.temperature = config.temperature;
    }

    if (config?.cache) addCacheBreakpoints(body);

    return processAnthropicStream(await this.post(body, model, config?.signal), onChunk);
  }

  private post(
    body: Record<string, unknown>,
    model: string,
    signal?: AbortSignal
  ): Promise<Response> {
    return apiFetch(
      this.options,
      "anthropic",
      "/v1/messages",
      {
        method: "POST",
        body,
        headers: VERSION_HEADER,
        signal,
        firstResponseMs: FIRST_RESPONSE_TIMEOUT_MS,
      },
      model
    );
  }
}

const EPHEMERAL = { type: "ephemeral" };

/** At most 4 breakpoints in a request: the last tool, the last message, and up to 2 in the system prompt. */
const MAX_SYSTEM_BREAKPOINTS = 2;

/**
 * Mark the end of the system prompt, of the tools and of the conversation so far as cache
 * breakpoints (at most 4 are allowed), so a later round of the same turn reads them from cache.
 * A system prompt sent as several blocks gets a breakpoint after each block but the last (the
 * last message's breakpoint covers that one), so a shared first block is cached on its own and
 * reused by requests whose later blocks differ.
 */
export function addCacheBreakpoints(body: Record<string, unknown>): void {
  if (typeof body.system === "string" && body.system) {
    body.system = [{ type: "text", text: body.system, cache_control: EPHEMERAL }];
  } else if (Array.isArray(body.system) && body.system.length) {
    const system = body.system as Array<Record<string, unknown>>;
    const marked = system.length === 1 ? 1 : Math.min(system.length - 1, MAX_SYSTEM_BREAKPOINTS);
    body.system = system.map((block, i) => (i < marked ? { ...block, cache_control: EPHEMERAL } : block));
  }
  const tools = body.tools as Array<Record<string, unknown>> | undefined;
  if (tools?.length)
    tools[tools.length - 1] = { ...tools[tools.length - 1], cache_control: EPHEMERAL };
  const messages = body.messages as Array<{ role: string; content: unknown }>;
  const last = messages[messages.length - 1];
  if (!last) return;
  const blocks =
    typeof last.content === "string"
      ? [{ type: "text", text: last.content }]
      : [...(last.content as Array<Record<string, unknown>>)];
  if (!blocks.length) return;
  blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], cache_control: EPHEMERAL };
  messages[messages.length - 1] = { ...last, content: blocks };
}

const VERSION_HEADER = { "anthropic-version": "2023-06-01" };

/** Strip trailing slashes, `/bedrock`, and `/v1` — requests add `/v1/messages` themselves. */
export function normalizeAnthropicUrl(url: string): string {
  return url
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/bedrock$/, "")
    .replace(/\/v1$/, "");
}

async function processAnthropicStream(
  res: Response,
  onChunk?: (chunk: StreamChunk) => void
): Promise<Message> {
  const contentBlocks: ContentBlock[] = [];
  let currentToolId = "";
  let currentToolName = "";
  let currentToolInput = "";
  let currentText = "";
  let usage: Usage | undefined;

  for await (const data of sseData(res)) {
    if (data === "[DONE]") continue;

    let event: Record<string, unknown>;
    try {
      event = JSON.parse(data);
    } catch {
      continue;
    }

    const eventType = event.type as string;

    if (eventType === "message_start" || eventType === "message_delta") {
      const reported = ((event.message as Record<string, unknown> | undefined)?.usage ??
        event.usage) as Record<string, unknown> | undefined;
      if (process.env.LSC_LLM_DEBUG) console.log(`[anthropic] ${eventType} usage`, JSON.stringify(reported));
      const merged = mergeAnthropicUsage(usage, reported);
      if (merged && merged !== usage) onChunk?.({ type: "usage", usage: merged });
      usage = merged;
    }

    if (eventType === "content_block_start") {
      const block = event.content_block as Record<string, unknown>;
      if (block.type === "tool_use") {
        currentToolId = block.id as string;
        currentToolName = block.name as string;
        currentToolInput = "";
        onChunk?.({
          type: "tool_use_start",
          id: currentToolId,
          name: currentToolName,
        });
      } else if (block.type === "text") {
        currentText = (block.text as string) || "";
      }
    } else if (eventType === "content_block_delta") {
      const delta = event.delta as Record<string, unknown>;
      if (delta.type === "text_delta") {
        const text = delta.text as string;
        currentText += text;
        onChunk?.({ type: "text_delta", text });
      } else if (delta.type === "input_json_delta") {
        const json = delta.partial_json as string;
        currentToolInput += json;
        onChunk?.({ type: "tool_use_delta", input_json: json });
      }
    } else if (eventType === "content_block_stop") {
      if (currentToolId) {
        let input: Record<string, unknown> = {};
        try {
          input = JSON.parse(currentToolInput);
        } catch {
          // empty input
        }
        contentBlocks.push({
          type: "tool_use",
          id: currentToolId,
          name: currentToolName,
          input,
        });
        onChunk?.({ type: "tool_use_end", id: currentToolId });
        currentToolId = "";
        currentToolName = "";
        currentToolInput = "";
      } else if (currentText) {
        contentBlocks.push({ type: "text", text: currentText });
        currentText = "";
      }
    } else if (eventType === "message_stop") {
      onChunk?.({ type: "message_stop" });
    } else if (eventType === "error") {
      const errMsg = (event.error as Record<string, string>)?.message || "Unknown error";
      onChunk?.({ type: "error", error: errMsg });
      throw new Error(errMsg);
    }
  }

  if (currentText && !contentBlocks.some((b) => b.type === "text")) {
    contentBlocks.push({ type: "text", text: currentText });
  }

  return usage
    ? { role: "assistant", content: contentBlocks, usage }
    : { role: "assistant", content: contentBlocks };
}

const tokenCount = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

/**
 * Usage from a `message_start` (input, cache and the first output count) or `message_delta`
 * (the running output count; some gateways repeat the input counts there, some as 0) folded into
 * what the stream reported before. Every count is cumulative, so the larger one wins.
 */
export function mergeAnthropicUsage(
  previous: Usage | undefined,
  reported: Record<string, unknown> | undefined
): Usage | undefined {
  if (!reported || typeof reported !== "object") return previous;
  const input = tokenCount(reported.input_tokens);
  const output = tokenCount(reported.output_tokens);
  const read = tokenCount(reported.cache_read_input_tokens);
  const write = tokenCount(reported.cache_creation_input_tokens);
  if (input === undefined && output === undefined && read === undefined && write === undefined) return previous;
  return {
    inputTokens: Math.max(input ?? 0, previous?.inputTokens ?? 0),
    outputTokens: Math.max(output ?? 0, previous?.outputTokens ?? 0),
    cacheReadTokens: Math.max(read ?? 0, previous?.cacheReadTokens ?? 0),
    cacheWriteTokens: Math.max(write ?? 0, previous?.cacheWriteTokens ?? 0),
  };
}
