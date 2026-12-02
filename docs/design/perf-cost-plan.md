# Roz chat: cost and speed plan

Goal: cut what each chat message costs and how long it takes, with no loss of answer quality or features.
Every step below either changes nothing the model sees (caching, measuring) or is gated on the eval set
from step 0.

## What a chat round costs today (measured on main, 0.11.0)

| Part sent on every round | Size |
|---|---|
| Tool schemas: 76 chat tools (`studio_*` hidden) | ~64.5k chars, about 18k tokens |
| System prompt: CLAUDE.md after `chatInstructions` | ~33.4k chars, about 9.3k tokens |
| System prompt: skills + commands list, rules | about 2–3k tokens |
| History: every earlier message and tool result | grows without limit |

- **The main chat loop doesn't use prompt caching.** `ConversationEngine.runToolLoop` and
  `answerWithoutTools` call `llm.chat(..., { model })` with no `cache`. The app builder, content drafter and
  cause picker do pass it (`addCacheBreakpoints` in `src-electron/llm/anthropic.ts`). So each round of a
  turn (up to 25) pays full price for ~30k fixed tokens plus the whole history again.
- **Knowledge tools can put very large results into the history.** `get_lsc_module_docs` returns a whole
  module: `order-management` is about 1 MB on disk, and the system prompt tells the model to look Order
  Management up. `RESULT_MAX_CHARS` (1.2M chars) only cuts results bigger than that. Whatever comes back is
  sent again on every later round and every later turn of the session.
- **The prompt repeats itself.** CLAUDE.md's Skills table (5.2k chars) repeats the `# Skills` list, and
  the Commands table (2.5k) repeats `# Slash Commands`. The MCP tool tables (~15k chars) mostly restate
  the tool descriptions the model already gets in the schemas. The useful parts are the CORRECT/WRONG
  object names and the NEVER rules.
- **Side calls use the chat model.** `pickCauses` (preflight on symptom messages) runs on the session's
  model, but it only classifies a message against a fixed list of cause titles.
- **Cost isn't visible.** Usage is only printed when `LSC_LLM_DEBUG` is set. Nothing records tokens per
  run, and there's no eval set to show that a change kept answers the same.

## Plan

### 0. Measure first (no behavior change)

1. Record usage per LLM call: parse `message_start` / `message_delta` usage (input, output,
   cache_creation, cache_read) in `processAnthropicStream` and the OpenAI equivalent. Return it on the
   `Message` and save it per run in SQLite next to the history (a `run_usage` row: session, round, model,
   tokens, ms). Add a dev-only total per message in the status bar or log.
2. Build a small eval set in `test/eval/`: about 30 real prompts covering diagnosis (pasted errors),
   "why can't rep X see Y", Order Management questions, doc lookups, a write that the gate queues, and a
   slash command. For each one, write down the tools it must call, the facts the answer must contain, and
   anything it must not do. Run them against the demo org (writes are fine there) with a script that drives
   `ConversationEngine` headless and scores the result: tool calls by rule, the answer with a rubric checked
   by a model.
3. Record a baseline: tokens, cost, rounds, time to first token and total time, and the score, for each
   prompt. Steps 2–5 below each have to keep the score (within noise over 3 runs) while lowering cost.

### 1. Turn on prompt caching for chat. Biggest win, nothing the model sees changes

- Pass `cache: true` in `runToolLoop` and `answerWithoutTools` (env switch `LSC_CHAT_CACHE=0` to turn it off,
  like `LSC_BUILDER_CACHE`).
- Split the system prompt into two blocks: the shared prompt, then `orgPromptSection`. Put a breakpoint after
  the shared block, so tools + shared prompt are one prefix that every session and org reuses within the
  cache window. The comment in `initialize()` already keeps the org section last for this reason.
- Breakpoints (at most 4): last tool, end of shared system, last message, and the previous user turn. The
  last one keeps cache hits when a round adds more than the lookback window of content blocks (several tool
  calls in one round).
- Keep the prefix byte-stable: tool order from the pool and the `read_skill` enum order should be
  deterministic (sort them). Add a test that builds the request twice and compares the bytes.
- Check `cache_read_input_tokens` on the gateway (`claude-code` connection) and on api.anthropic.com. The
  OpenAI path caches prefixes automatically, so it needs nothing.
- Expected: on a 6-round turn the ~30k fixed tokens are paid once at 1.25× and then read at 0.1×, and earlier
  history is read from cache too. That should take roughly 60–80% off input cost on multi-round turns, and
  time to first token should drop on later rounds. Step 0 measures the real number.

### 2. Stop big results from staying in the history (eval-gated)

- `get_lsc_module_docs`, `get_lsc_guide`, `get_lsc_help_doc`: when the content is over about 40k chars,
  return the module's table of contents (file and section headings with sizes) plus the overview. Add a
  `section` / `file` parameter to fetch one part. `search_lsc_knowledge` already returns excerpts and
  sections. Update the tool descriptions and the Order Management line in the system prompt to match.
- Give knowledge tools their own cap in `result-cap.ts` (for example 60k chars, with the same "cut" note
  pointing to `section`), and keep 1.2M only as a backstop for everything else.
- Long sessions: when restoring or continuing a session, replace tool results from turns before the last
  2 user turns that are over about 8k chars with a short stub: tool, input, size, "call it again if you need
  it". The UI keeps the full result. This is the change most likely to hurt answers, so it ships behind a
  setting, only if the eval (including follow-up questions about an earlier result) holds.

### 3. Remove repeats from the system prompt (eval-gated)

In `chatInstructions` (keep CLAUDE.md as it is for developers):
- Drop the `Skills` and `Commands` tables (the generated lists already cover them).
- In `MCP Server Tools`, drop table rows that repeat a tool's own description. Keep every
  **CRITICAL / NEVER / CORRECT / WRONG** paragraph and the presentation-wording rules. Move anything a
  table row says that the tool description doesn't into the tool's description in `src/`, so nothing is lost.
- Drop the Claude Code-only org selection rules 2–4 (`set_target_org` is refused in sessions anyway). Keep
  the one line saying the session's org is fixed.
- Add a test that the chat prompt still contains every CRITICAL/NEVER rule and every WRONG object name.
- Expected: about 6–8k fewer tokens per request. With caching on these tokens are cheap, so this matters
  less for cost than for less noise and the first round of each session.

### 4. Use a small model for side calls (eval-gated)

- Run `pickCauses` on a small model (Haiku 5.5) when the connection lists one, else on the session model.
  Add a `sideModel` to the connection: picked from `listModels`, can be overridden in Settings.
- Score it on the known-causes corpus (the symptoms in `knowledge/troubleshooting/known-causes.yaml` and the
  diagnose tests). Ship only if picks match the session model's.
- Same check later for session titles, if a model writes them.
- Chat, the app builder, content drafts and script assist stay on the user's chosen model.

### 5. Trim tool schemas (low priority once step 1 is in)

- Shorten the longest descriptions (`simulate_initial_sync` 3.4k chars, `update_db_schema`,
  `upload_presentation`, `check_om_config` 1.2k of description). Move long explanations into the skill the
  model reads on demand. The schema snapshot test will show the diff.
- Don't hide or defer tools. Tool choice accuracy matters more than about 18k tokens that are cached.

### 6. Speed outside the model (no behavior change)

- `searchKnowledge` reads all of `knowledge/` (about 9.4 MB) from disk on every call. Build an in-memory index
  once, the first time it's used (content, titles, sections), and reuse it. Results stay the same, and a
  test compares old and new output for a list of queries.
- `PromptBuilder.getSkillIndex` / `getCommandList` re-read every skill file for each `sendMessage` (through
  `readSkillTool`). Read them once per process (dev builds can keep reloading).
- The Salesforce side is already tuned (limiter, direct REST, Tooling writes, shared reads, Studio cache), so
  there's nothing planned there.

## Order and rough size

| Step | Effort | Risk to answers | Expected effect |
|---|---|---|---|
| 0 Measure + eval | 2–3 days | none | makes the rest provable |
| 1 Caching | 0.5–1 day | none | biggest cost and latency cut |
| 6 Local speed | 0.5 day | none | faster doc tools |
| 2 Big results | 1–2 days | medium (stubs) | cuts history growth, prevents context overflow |
| 3 Prompt repeats | 1 day | low | ~6–8k tokens per request |
| 4 Small side model | 0.5–1 day | low | cheaper, faster preflight |
| 5 Tool schemas | 0.5 day | low | small |
