export interface Message {
  role: "user" | "assistant" | "system";
  content: string | ContentBlock[];
  /** Tokens the request that produced this reply used, when the endpoint reported them (replies only). */
  usage?: Usage;
}

/** Tokens one model request used. `inputTokens` excludes what was read from or written to the cache. */
export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/**
 * The system prompt: one string, or parts sent as separate blocks. With `cache` each part but the
 * last ends a cached prefix, so a part that is the same for every session (the shared prompt) is
 * reused when a later one (the session's org) differs.
 */
export type SystemPrompt = string | string[];

/** The system prompt as one string, for endpoints that take only one. */
export function systemText(system: SystemPrompt): string {
  return typeof system === "string" ? system : system.filter(Boolean).join("\n\n");
}

export interface ContentBlock {
  type: "text" | "image" | "tool_use" | "tool_result";
  text?: string;
  source?: { type: string; media_type: string; data: string };
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: string;
  is_error?: boolean;
}

export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface StreamChunk {
  type: "text_delta" | "tool_use_start" | "tool_use_delta" | "tool_use_end" | "message_stop" | "error" | "usage";
  text?: string;
  id?: string;
  name?: string;
  input_json?: string;
  error?: string;
  /**
   * With `usage`: the tokens the stream has reported so far (each count is cumulative). A request
   * that is stopped or breaks before it finishes never returns its `Message`, so this is how a caller
   * still learns what it used.
   */
  usage?: Usage;
}

export interface LLMProviderConfig {
  model?: string;
  maxTokens?: number;
  temperature?: number;
  /** Ask the endpoint to cache the system prompt, tools and conversation so far (Anthropic only; others ignore it). */
  cache?: boolean;
  /** Aborts the request and its stream. */
  signal?: AbortSignal;
  /** "none": the model must answer in text — tools stay defined (the history has tool calls) but can't be called. */
  toolChoice?: "none";
}

export interface LLMProvider {
  id: string;
  name: string;
  chat(
    systemPrompt: SystemPrompt,
    messages: Message[],
    tools: ToolDefinition[],
    config?: LLMProviderConfig,
    onChunk?: (chunk: StreamChunk) => void
  ): Promise<Message>;
  validateCredentials(): Promise<boolean>;
  /** Model ids the provider serves, when it can list them. */
  listModels?(): Promise<string[] | null>;
  /** Send a tiny message to `model`; throws a readable error when that fails. */
  probe?(model: string): Promise<void>;
}

