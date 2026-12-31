# Claude for Life Sciences Cloud (LSC)

A Claude Code plugin providing LSC-specific knowledge, templates, tools, skills, and agents for LSC Customer Engagement implementations.

## Diagram Output — Electron App

When running inside the Electron app and a user asks to see something in "diagram form", "as a diagram", "visualize this", or similar phrasing, **always use Mermaid syntax** (` ```mermaid ` code blocks). The Electron app renders Mermaid diagrams as interactive SVGs with zoom, pan, and fullscreen controls. Do not use ASCII art or plaintext diagrams when Mermaid can represent the content.

## UI Work — Electron App

Any change under `src-renderer/` follows the `roz-ui` project skill (`.claude/skills/roz-ui/SKILL.md`): shared primitives in `src-renderer/components/ui/`, Lucide icons, design tokens, no accent stripes, and all three async states. `test/unit/ui-conventions.test.ts` enforces the mechanical rules. A UI change isn't done until you've looked at it with `node scripts/ui-shots.mjs tour` (after `npm run electron:build`).

## Model Connections — Electron App

The app reaches a model through one saved connection (`src-electron/llm/`): `claude-code` (Salesforce employees — the gateway, `apiKeyHelper`/token and `ANTHROPIC_CUSTOM_HEADERS` read from Claude Code's `~/.claude/settings.json` at connect time; the gateway host is never shipped in the app), `anthropic` (personal key), `anthropic-gateway` (a company gateway serving `/v1/messages`), `openai`, or `openai-compatible` (Azure OpenAI, LiteLLM, Ollama, company gateways serving `/chat/completions`). OpenAI-style connections are best-effort: `openai.ts` converts the engine's Anthropic-shaped history and tools to Chat Completions and back; prompts aren't tuned per model. The app and its assistant are called **Roz** ("Roz for LSC" as the app name; "Ask Roz" labels on every connection — `ASSISTANT_NAME` in `connection.ts`, read through `hooks/useAssistantName.tsx`). Settings picks one of five Roz icons (`ROZ_ICONS` in `src-electron/app-icon.ts`, copied in `src-renderer/app-icon.ts` and kept equal by a test; drawn by `build/icon-src/roz.py`, rendered by `build/icon-src/export.sh`): it swaps the Dock icon (window icon on Windows/Linux) at runtime and the sidebar and welcome logos; the bundle icon Finder shows is always the default, `bold`. Settings' **Appearance** (System / Light / Dark, `theme` in settings.json) sets `nativeTheme.themeSource` (`src-electron/theme.ts`), previewed live and reverted on Cancel; `styles.css` holds a dark palette in `:root` and a light one under `prefers-color-scheme: light`, and Mermaid diagrams re-render in the palette on screen (`src-renderer/mermaid.ts`). Keys and tokens live in the OS keychain (`src-electron/secrets.ts`, safeStorage), never in settings.json and never sent to the renderer; token commands run in the main process; tokens only go over https (http for localhost only — `baseUrlProblem`). All requests use Electron's `net.fetch` for system certificates and proxies. Anthropic chat requests are prompt-cached (tools, the shared system prompt and the session's org section as separate breakpoints, then the latest message; skills and commands listed in name order so the prefix stays byte-identical; `LSC_CHAT_CACHE=0` turns it off), and every request's token usage (cache reads and writes included) and time go into the `llm_usage` table (`src-electron/engine/usage-store.ts`; `LSC_LLM_DEBUG` logs a per-message total), including requests that were stopped or broke off, marked `stopped` / `failed` in `ended` with the counts their stream had reported by then (providers send them as `usage` chunks), so those rows are a lower bound. `scripts/chat-eval/run.ts` runs the cases in `cases.yaml` through the real chat engine against an org (writes answered "queued", nothing written) and reports pass/fail, tokens and time; `--compare` diffs two runs. The setup screen tests a connection (list models + one tiny message) before saving it; startup reconnects with the saved connection, else Claude Code's gateway, else `ANTHROPIC_API_KEY`. The launch screen waits only for the model (`engine:start` lists models); the selected org's MCP server starts in the background — Studio waits on `mcpReady`, a session's first message on its own server, and the status bar's tool count arrives with `engine:tools`.

## First-run Tour — Electron App

An eleven-step tour (`src-renderer/components/OnboardingTour.tsx`, steps, groups and gating in `src-renderer/onboarding.ts`) opens once after Roz first connects to a model (never over the setup screen), with its steps listed under "Getting started" and "Studio". Getting started: what Roz is; connecting an org, a live checklist from `useOrgs()` (`orgSetupState`: the sf CLI runs — else its npm install command to copy, **Download the installer** and **Check again**; there's a login — else **Log in to production…** / **Log in to a sandbox…** and the `sf org login web` command; an org is chosen); asking in chat; reviewed writes. Studio: an overview of its four sections, then one step each for Setup and readiness, the iPad preview, Build and Testing, each with an **Open …** button to that Studio page (`open` on the step; disabled with no org), and the release bar. Last, where to start (**Run a health check**, **Open Studio**, **Ask a question**). Closing it at any step saves `onboardingSeen` (the `ONBOARDING_VERSION` seen) in settings.json; bump the version when the tour changes enough to show it again. The status bar's **Help** menu offers **Take the tour** and **Get started in chat** (`/lsc:getting-started` in a new chat's composer). `ui-shots.mjs tour` screenshots every step when the tour is open.

## Updates — Electron App

The installed Mac app updates itself from GitHub Releases (`src-electron/updater.ts`, `electron-updater`; feed is `publish` in `electron-builder.yml`, and every release attaches `latest-mac.yml`, so a release missing it never reaches installed apps). The repo is public, so no token ships with the app. It checks 30 s after launch and every 4 hours, downloads in the background, and installs when the app quits; once downloaded, the status bar shows **Restart to update**. Settings' **Updates** shows the version, the state and **Check for updates**. Dev builds, other platforms, `ROZ_UPDATES=0` and an app run from the disk image or a translocated copy don't update (`updateBlocker` in `src-electron/update-state.ts`; renderer copy of the state and its wording in `src-renderer/update.ts`). Squirrel only installs an update signed with the same Developer ID as the running app.

## Orgs as Workspaces — Electron App

In the Electron app the selected org is the workspace: the org switcher at the top of the sidebar (`src-renderer/components/OrgSwitcher.tsx`, state in `hooks/useOrgs.tsx`, sf CLI parsing and org kind in `src-electron/orgs.ts`) picks it, and Studio, the session list and the Library follow it. Each session is bound to the org selected when it was created (by connection username, lowercased — several aliases can share one instance) and keeps it; opening a session from another org switches the workspace first, and switching orgs restores the session last viewed there. The composer shows the session's org (a Production pill on production hosts) and offers "Log in again" when that connection has expired or gone. Each connection gets its own MCP server (`src-electron/mcp/pool.ts`), so a session keeps running against its org while you work in another; the switcher marks orgs with running sessions. The model is told the session's org in its system prompt and `set_target_org` is refused in sessions (`src-electron/engine/session-org.ts`); in production it must confirm before writes. Library items record their org when saved and are shown for "This org" or "All orgs"; switching orgs puts the Library back on "This org". Pins are per org (a pinned session is pinned in its own org). The sidebar's **Search sessions** field matches titles and message text (`searchConversations` in `src-electron/engine/history.ts`, `history:search`), scoped "This org" or "All orgs" (reset to "This org" on a switch); in All orgs, sessions bound to another org carry its name, and opening one switches to it. Sessions and items from before this have no org: they show in every org in a collapsed "Not linked to an org · N" section, and a session binds to the current org on its next message. A row's menu offers "Move to [org]", and the section's menu "Move all to [org]" and "Delete N sessions…" (`history:move-to-org` binds only sessions still without an org — bound sessions never move between orgs; `history:delete-many`). Library items with no org of their own take their session's, so they move with it. Settings shows the org read-only. `listSfOrgs` (`src-electron/orgs.ts`) caches `sf org list` for 20s and then serves the last list while refreshing it, so resolving the selected org never waits on the CLI; the org menu's refresh always runs it fresh. Before the first full listing (about 9 s with a dozen orgs, since it checks every login) callers get a quick `--skip-connection-status` one, and the renderer's first `sfOrg:list` (`quick`) gets the full one, with expired logins, on `sfOrg:listed`. When the org has no sessions of its own, the sidebar's empty state says how many are in other orgs and offers **Go to [org]** for up to three (`sessionsElsewhere` in `src-renderer/orgs.ts`).

Only LSC admins are offered as workspaces. `src-electron/org-roles.ts` checks each logged-in connection as itself, in the background, three at a time (one query: the standard `LifeSciencesCommercialAdmin` permission set and whether the user holds it; customer clones don't count). The result is `admin`, `user` (an LSC org, not an admin — e.g. a rep added for First sync) or `other` (no LSC). Roles are cached in userData `org-roles.json` for 24 hours and pushed to the renderer (`sfOrg:roles`); the menu's Refresh checks them all again, and a failed check keeps the last answer. The switcher lists admins, plus connections not yet checked or logged out, and folds the rest under a collapsed "Other connections · N" ("Test user" / "No LSC" in their subtitle). These stay selectable; the section opens on its own when a search matches only them. When the selected connection isn't an admin, the switcher's subtitle says so in amber, and the menu explains what won't work and offers "Switch to [admin]" if an admin connection exists on the same org.

## Chat Writes Are Reviewed — Electron App

The chat tool loop never runs a write unreviewed. `src-electron/engine/write-gate.ts` is the `gateTool` hook of each session's engine (wired in `getOrCreateEngine`, `ipc/handlers.ts`). `WRITE_TOOLS` / `READ_TOOLS` classify every non-Studio MCP tool (`test/unit/electron/write-gate.test.ts` fails when a tool registered in `src/` is in neither list); `import_config` is a write only in `ui` / `apply` mode, and a tool the gate doesn't know counts as a write. For a write, the gate first asks the session's server `studio_fix_for_tool`: when Studio can express the call as its own changes (`src/studio/fix-for-tool.ts`, same `StudioFix` shapes the UI queues, `from` read live, `affects` the record's profiles for mobile categories), it sends `tray:queue` and answers the model `{"status":"queued",...}` (nothing written; the user reviews and applies in Studio's tray); a call that already matches the org answers `no-change`. Otherwise (`unsupported`, or the server can't answer) it sends `chat:approval-request` with a one-sentence `describeWrite` summary and waits for **Allow** (the tool then runs) or **Deny** (the model gets "The user declined this change…" as an error) through `chat:approval-respond`; `ApprovalBroker` keeps the waiting ones for `chat:approval-list` and sends `chat:approval-settled`. An aborted run (the engine passes an `AbortSignal` in the gate's call) or a missing window settles as denied, so a run never hangs. Production orgs use the same flow (the request carries `production`; the tray's own "I want to change production" tick still applies). The session prompt (`WRITE_REVIEW_PROMPT`, `engine/session-org.ts`) tells the model to make the call rather than ask in text first and to report queued / declined truthfully. Some tools also have a per-user-message limit (`PER_MESSAGE_LIMITS` in `engine/tool-budget.ts`, counted on the run's `AbortToken`): `check_user_access` runs at most twice per message, and further calls are refused with a hint to look at what the reps share instead of checking them one by one.

## Chat System Prompt — Electron App

`src-electron/engine/prompt-builder.ts` builds Roz's system prompt from this file, minus the developer sections (`chatInstructions`: every "— Electron App" section but Diagram Output, Architecture, Project Structure, Installation, Development Guidelines, Resources, and the LSC Studio Tools table, which led the model to call `studio_*` tools it can't use; also the Skills, Commands and Agents tables, the MCP Resources and Prompts tables, and Org Selection's Claude Code rules 1–3). Skills and commands are listed by name and `description` frontmatter only; the model reads one with the engine's own `read_skill` tool (`readGuide`, answered in `conversation.ts` before the write gate; a typed `/lsc:` command is still injected whole). A skill without `description` frontmatter fails `test/unit/electron/prompt-builder.test.ts`.

## Org Selection — IMPORTANT

In the Electron app a session's org is fixed (see above): never call `set_target_org` there. The rules below apply to Claude Code.

When connecting to a Salesforce org, follow these rules strictly:

1. **If only one org is authenticated**, use it automatically — do not ask the user.
2. **If multiple orgs are authenticated and no target is set**, ask the user **exactly once** which org to use, then call `set_target_org` with their choice.
3. **Once an org is selected (via `set_target_org` or auto-detection), NEVER ask again.** The choice persists for the entire session. All tools automatically use the selected org.
4. **Do not call `check_lsc_setup` or `list_sf_orgs` before every operation.** Only call them if the user explicitly asks about setup or if a tool returns an authentication error.

## Architecture

This is a **Claude Code Plugin** providing an all-in-one LSC solution:

```
┌─────────────────────────────────────────────────────────────┐
│                      Claude Code                             │
├─────────────────────────────────────────────────────────────┤
│                                                              │
│  ┌─────────────────────────────────────────────────────────┐ │
│  │              LSC-for-Claude (Plugin)                     │ │
│  ├─────────────────────────────────────────────────────────┤ │
│  │                                                          │ │
│  │  Skills (Auto-invoked)    │   Commands (User-invoked)   │ │
│  │  ─────────────────────    │   ─────────────────────────  │ │
│  │  • lsc-implementation     │   • /lsc:setup-plugin        │ │
│  │  • lsc-troubleshoot       │   • /lsc:soql-query               │ │
│  │  • salesforce-query       │   • /lsc:describe            │ │
│  │  • lsc-data-model         │   • /lsc:help                │ │
│  │                           │   • /lsc:docs                │ │
│  │                           │                              │ │
│  │  Agents (Subagents)       │   MCP Server (Tools)         │ │
│  │  ─────────────────────    │   ───────────────────────── │ │
│  │  • lsc-consultant         │   • LSC knowledge tools      │ │
│  │  • lsc-admin              │   • Salesforce org tools     │ │
│  │  • lsc-developer          │   • SOQL, CRUD, metadata     │ │
│  │                           │                              │ │
│  └─────────────────────────────────────────────────────────┘ │
│                           │                                  │
│                           ▼                                  │
│                    Salesforce CLI (sf)                       │
│                           │                                  │
│                           ▼                                  │
│                  Your LSC Salesforce Org                     │
└─────────────────────────────────────────────────────────────┘
```

## Plugin Components

### Skills (Claude auto-invokes based on context)
| Skill | Description |
|-------|-------------|
| `lsc-implementation` | Guides module implementations with best practices |
| `lsc-implementation-review` | Reviews an implementation/design against field-observed anti-patterns (sharing model, sample/inventory, mobile sync, over-customization, territory, MDM, Agentforce, UAT/go-live discipline) — proactively flags known-bad decisions before go-live |
| `lsc-troubleshoot` | Diagnoses and resolves LSC issues |
| `lsc-mobile-validation` | Validates mobile app configuration (DB Schema, sync settings) |
| `lsc-home-page-configuration` | Guides home page setup for web and mobile apps |
| `lsc-quick-actions-configuration` | Guides quick actions and custom actions setup for web and mobile |
| `lsc-visit-management` | Guides visit management configuration and troubleshooting for web and mobile (Status editable on create, late-submit delay reason, Additional Information on Visit Engagement, iPad child records missing after sync) |
| `lsc-sample-management` | Guides sample inventory and sample limits configuration |
| `lsc-account-management` | Guides account management configuration (addresses, affiliations, licenses, DCR, search) |
| `lsc-activity-plan` | Guides activity plan configuration (account goals, weighted goals, shared goals, batch jobs, measures) |
| `lsc-territory-alignment` | Guides territory alignment configuration (explicit assignments, geo rules, affiliation rules, batch jobs) |
| `lsc-user-management` | Guides user provisioning, permission sets, PSLs, profiles, role hierarchy, and license capacity |
| `lsc-key-account-management` | Guides KAM account plans, goal definitions, action plan templates, stakeholders, and participants |
| `lsc-lists-filters` | Guides account lists, dynamic filters, static lists, advanced filters, and bulk actions configuration |
| `lsc-field-email` | Guides field email setup — templates, jobs, queue, consent integration, and mobile requirements |
| `lsc-intelligent-content` | Guides CLM/presentation management — upload, distribution, tracking, and presentation settings |
| `lsc-calendar-tot-routine` | Guides calendar, Time Off Territory, routines, and Planner Administration configuration |
| `lsc-surveys` | Guides survey configuration and usage — sharing, launch points, and response tracking |
| `lsc-product-management` | Guides product hierarchy, territory alignment, messages/objectives, and account restrictions |
| `lsc-app-alerts` | Guides app alerts and notifications — creation, territory targeting, deep links, and alert types |
| `lsc-next-best` | Guides NBC/NBA/NBM configuration — data model, widgets, Einstein Studio integration |
| `lsc-consent-management` | Guides consent capture, communication subscriptions, channels, and compliance snapshots |
| `lsc-agentforce` | Guides Agentforce for LSC (Winter '26) — Field Sales Agent, topics, actions, and Einstein Studio |
| `lsc-order-management` | Guides Order Management (quoted orders) and Store Check — pricing procedure chain, offline pricing limits, Quote product availability, quotable-product checklist, quote locking and unlock approval, quote PDFs |
| `lsc-provider-engagement-compliance` | Guides Provider Engagement Compliance (Japan EPPV/MID) — Care Programs, compliance action plans and cycles, Account Compliance tab, Report Compliance Activity, cycle reporting |
| `lsc-events-management` | Guides Events Management configuration — Managed Events, speaker events, participants, resources, budgets, stage paths |
| `lsc-custom-scripts` | Guides custom script configuration for validation, checklists, and Visit Action Validation (IIFE patterns, CodeText, Locker Service gotchas) |
| `salesforce-query` | Helps construct and execute SOQL queries |
| `lsc-mobile-app-settings` | Manages mobile Application Settings (default browser, password, search, notifications, dynamic actions) |
| `lsc-db-schema` | Manages DB Schema records (mobile object sync configuration, SOQL filters, enable/disable objects) |
| `lsc-briefings` | Guides Briefings (Daily Podcasts) configuration and troubleshooting |
| `lsc-data-model` | Expert knowledge of the LSC data model |
| `lsc-health-check` | Guides org health assessment and configuration verification |
| `lsc-performance-validation` | Validates a customer configuration against performance NFRs/SLAs (predicted mobile sync volume, field sync telemetry, pass/warn/fail assessment) |
| `lsc-data-migration` | Guides data loading and migration (account hierarchies, territory assignments, Veeva CRM migration) |
| `lsc-config-migration` | Guides configuration migration between orgs (export → diff → selective import of admin settings, DB Schema, trigger handlers, actions; create + update-only safe apply) |
| `lsc-demo-data-loading` | Guides loading demo data into LSC orgs (territories, accounts, HCPs, NPIs, contact points, PATI/PATS, business licenses, therapy-area scenarios, localization) |
| `lsc-integration-patterns` | Guides integration patterns (MDM, ERP, IQVIA, email providers, video platforms) |
| `lsc-reporting-analytics` | Guides CRM Analytics, reports, dashboards, and KPI configuration |

### Commands (User-invoked with `/lsc:command`)
| Command | Description |
|---------|-------------|
| `/lsc:setup-plugin` | Check plugin status and connect to Salesforce org |
| `/lsc:soql-query` | Run a SOQL query against your org |
| `/lsc:describe` | Describe a Salesforce object's fields |
| `/lsc:help` | Search the LSC knowledge base by topic |
| `/lsc:docs` | Browse and navigate LSC documentation by category |
| `/lsc:validate-mobile` | Validate mobile app configuration for deployment |
| `/lsc:generate-metadata-cache` | Generate mobile metadata cache programmatically |
| `/lsc:audit` | Audit mobile configuration against best practices |
| `/lsc:configure-home-page` | Interactive wizard to configure and validate home page |
| `/lsc:configure-quick-actions` | Interactive wizard to configure quick and custom actions |
| `/lsc:configure-visits` | Interactive wizard to configure and validate visit management |
| `/lsc:configure-samples` | Interactive wizard to configure and validate sample management |
| `/lsc:configure-accounts` | Interactive wizard to configure and validate account management |
| `/lsc:configure-activity-plan` | Interactive wizard to configure and validate activity plans |
| `/lsc:configure-territory` | Interactive wizard to configure and validate territory alignment |
| `/lsc:configure-users` | Interactive wizard to configure and validate user management |
| `/lsc:configure-custom-scripts` | Interactive wizard to configure and validate custom scripts for validation |
| `/lsc:open-org` | Open the Salesforce org in the browser |
| `/lsc:diff-orgs` | Compare configuration between two Salesforce orgs |
| `/lsc:health-check` | Run a comprehensive LSC org health check |
| `/lsc:perf-assessment` | Assess mobile sync performance against an NFR profile (pass/warn/fail report) |
| `/lsc:release-notes` | View LSC release notes by Salesforce release |
| `/lsc:export-config` | Export LSC org configuration as JSON |
| `/lsc:import-config` | Import LSC configuration from JSON export |
| `/lsc:status` | View a dashboard of the connected LSC org |
| `/lsc:configure-briefings` | Interactive wizard to configure and validate Briefings (Daily Podcasts) |
| `/lsc:diagnose-briefings` | Diagnose why Briefings isn't working — validates toggle, permissions, flows, DB Schema |
| `/lsc:getting-started` | Interactive onboarding — check setup, discover capabilities, get started |
| `/lsc:launch-app` | Build (first run) and launch Roz for LSC, the desktop app (Electron) |

### Agents (Specialized subagents)
| Agent | Description |
|-------|-------------|
| `lsc-consultant` | Senior implementation consultant for complex projects |
| `lsc-admin` | Administrator for day-to-day operations |
| `lsc-developer` | Developer for OmniStudio and custom development |
| `lsc-docs-researcher` | Searches live official Salesforce Help documentation for LSC setup, features, and admin configuration |

## Target Users

- **Consultants**: Implementing LSC for new customers, need guidance on best practices
- **Developers**: Building custom functionality and integrations on LSC
- **Administrators**: Managing operations, troubleshooting, and optimizing implementations

## MCP Server Tools

The plugin includes an MCP server that provides these tools:

### Knowledge & Documentation Tools

| Tool | Description |
|------|-------------|
| `list_lsc_modules` | List all 28 LSC4CE modules with documentation |
| `get_lsc_module_docs` | Get detailed documentation for a specific module. A module over 40k characters (order-management, visit-management, …) returns its contents (files, headings, sizes); `file` and `section` read one part (`src/tools/module-docs.ts`). `explain_lsc_concept` and `get_lsc_admin_setup` use the same limit |
| `search_lsc_knowledge` | Search across all documentation for topics/terms |
| `explain_lsc_concept` | Get explanation of LSC concepts (ARC, Sample Limits, etc.) |
| `get_lsc_admin_setup` | Get admin configuration guidance for a feature |
| `list_lsc_help_docs` | List all available documentation (help, guides, exercises, troubleshooting) |
| `get_lsc_help_doc` | Get official Salesforce help documentation for a topic |
| `get_lsc_guide` | Get guide documentation (developer guide, mobile setup) |
| `get_lsc_troubleshooting` | Get common issues and troubleshooting documentation |
| `get_lsc_exercise` | Get hands-on exercise documentation |

#### Salesforce Org Tools

| Tool | Description |
|------|-------------|
| `check_lsc_setup` | Check if SF CLI is installed and orgs are authenticated |
| `install_sf_cli` | Install Salesforce CLI via npm (with user consent) |
| `list_sf_orgs` | List all authenticated Salesforce orgs |
| `set_target_org` | Set which org to use for operations |
| `open_org` | Open the target org in the browser, optionally to a specific page path |
| `run_soql` | Execute SOQL queries against the target org |
| `describe_sobject` | Get object metadata (fields, types, etc.) |
| `get_record` | Retrieve a specific record by ID |
| `create_record` | Create a new record |
| `update_record` | Update an existing record |
| `delete_record` | Delete a record |
| `generate_mobile_metadata_cache` | Generate mobile metadata cache for specified profiles |
| `upload_presentation` | Upload a presentation (.pptx, .pdf, or .zip files) to LSC Intelligent Content. Auto-detects format: PPTX converts via LibreOffice, PDF uploads directly, HTML ZIPs are validated and uploaded as pages. All formats use the Bulk Presentation API. |
| `distribute_presentation` | Distribute a presentation to territories. Creates PresentationShare records with territory Group IDs (TerritoryAndSubordinates for cascading). |
| `assign_presentation_content` | Assign topics to a presentation and/or products to its pages. Creates TopicAssignment and PresentationPageProduct records. |
| `diff_orgs` | Compare LSC configuration between two orgs. Compares trigger handlers, admin settings, DB Schema, and actions to identify configuration drift. |

**CRITICAL — Presentation language interpretation:**
- **"associate with X" / "link to X" / "tag with X"** → X is a **Topic** name. Search `Topic` object, then call `assign_presentation_content` with `topicNames`. NEVER search Territory2 for this.
- **"give access to [person]" / "grant access to [person]"** → Look up the person's territory via `UserTerritory2Association`, then call `distribute_presentation` with that territory ID.
- **"distribute to [territory]"** → Call `distribute_presentation` directly with the territory ID.

#### LSC Action Tools

**CRITICAL: These are the ONLY tools that work for LSC actions. NEVER use run_soql, Bash, delete_record, or create_record for actions.**

| Tool | Description |
|------|-------------|
| `list_lsc_actions` | List Quick Actions and Custom Actions via Tooling API (includes IDs, profiles) |
| `create_quick_action` | Create a Quick Action (Email, NewVisit, LogCall, etc.) |
| `create_custom_action` | Create a Custom Action (URL, App, Utterance) |
| `update_lsc_action` | Update an existing Quick/Custom Action (label, fields, profiles, active status) |
| `delete_lsc_action` | Delete a Quick Action or Custom Action by ID or name |
| `check_mobile_cache_status` | Check mobile metadata cache status |

**NEVER use run_soql to query actions or cache status. These objects DO NOT EXIST:**
- `LifeSciCustomAction__mdt`, `CustomAction__c`, `QuickAction__mdt`, `LifeSciConfigType__c`
- `MobileMetadataCache__c`, `MobileApplicationDetail`, `lsc4ce__MobileMetadataCache__c`

**To update an action:** Call `update_lsc_action` with the ID or name and the fields to change.
**To delete an action:** Call `delete_lsc_action` with the ID or name.
**To check cache status:** Call `check_mobile_cache_status`.

#### Admin Console & Trigger Handler Tools

| Tool | Description |
|------|-------------|
| `list_trigger_handlers` | List trigger handlers and their active/inactive status |
| `toggle_trigger_handler` | Enable or disable a specific trigger handler by DeveloperName |
| `list_admin_settings` | List Admin Console settings by category with field values |
| `update_admin_setting` | Update an existing Admin Console setting or field value |
| `create_admin_setting` | Create a new Admin Console setting with field values |

**To enable/disable a feature (e.g., DCR):** Call `list_trigger_handlers` to find the handler, then `toggle_trigger_handler` to enable/disable it.
**To view/modify Admin Console settings:** Call `list_admin_settings` with a category, then `update_admin_setting` to change values.

**NEVER use `run_soql`, `get_record`, or `describe_sobject` for Admin Console settings (including DbSchema records).** These are Tooling API entities (`LifeSciConfigRecord`, `LifeSciConfigFieldValue`, `LifeSciConfigCategory`) — they do NOT exist in standard SOQL. Always use `list_admin_settings`, `update_admin_setting`, and `create_admin_setting` instead. `list_admin_settings` already returns complete record details including all field values — there is no need to call `get_record` for additional information.

#### DbSchema Tools

| Tool | Description |
|------|-------------|
| `list_db_schema` | List all DB Schema records with SObject, Type, Active, SOQL filter, sync direction |
| `get_db_schema` | Get full details of a DB Schema record (field values + profile assignments) |
| `create_db_schema` | Create a new DB Schema record with correct data types (OBJECT, LONGTEXT, FIELD, etc.) |
| `update_db_schema` | Update a DB Schema record's fields (whereSoql, oneWaySync, attachments, etc.) |
| `toggle_db_schema` | Enable or disable a DB Schema record (IsActive toggle) |

**Use these dedicated tools instead of the generic `list_admin_settings`/`update_admin_setting`/`create_admin_setting` for DbSchema records.** The generic tools work but the dedicated tools handle all 7 data types (TEXT, INTEGER, PICKLIST, BOOLEAN, LONGTEXT, OBJECT, FIELD) correctly and provide a better interface.

**NEVER use `run_soql`, `get_record`, or `describe_sobject` for DbSchema records.** These are Tooling API entities (`LifeSciConfigRecord`, `LifeSciConfigFieldValue`) — they do NOT exist in standard SOQL.

**CORRECT field names:** `SObject`, `Type`, `WhereSoql`, `DeltaDateField`, `OneWaySync`, `AttachmentsSupport`, `MandatoryFields`.
**WRONG field names (DO NOT USE):** `EntityType`, `SOQLFilterCondition`, `DeltaSyncDateField`, `WebToMobileSync`, `AttachmentDownloadMethod`.

#### Navigation Tab Tools

| Tool | Description |
|------|-------------|
| `list_navigation_tabs` | List mobile navigation tabs configured in Admin Console > Mobile > UI Settings |
| `add_navigation_tab` | Add a new navigation tab to LSC Mobile with label, tab name, order, and profile assignments |

**Navigation tabs are stored as `LifeSciConfigRecord` records (Tooling API) in the "UISchema" category.** Use these dedicated tools rather than `list_admin_settings`/`create_admin_setting` for tab management.

**After adding a tab:** Verify it appears in **Admin Console > Mobile > UI Settings**, then regenerate the mobile metadata cache for the tab to appear in the iPad app.

#### Visit Management Tools

| Tool | Description |
|------|-------------|
| `check_visit_config` | Check Visit Management configuration (record types, settings, compliance, territory info, mobile cache) |
| `add_visit_engagement_sidebar_item` | Add a custom object as a related list on a Visit page layout so it appears in the visit engagement sidebar on mobile. Retrieves the layout XML, inserts the related list, and deploys it back. |

**CORRECT object names:** `Visit`, `ProviderVisit`, `ProviderVisitProdDetailing`, `ProviderVisitProdDiscussion`, `ProviderAcctTerritoryInfo`, `ComplianceStatementDef`.
**WRONG names (DO NOT USE):** `Visit__c`, `ProviderVisit__c`, `VisitSetting__c`, `VisitConfiguration__mdt`, `VisitRecordType__c`, `VisitType__c`.

#### Sample Management Tools

| Tool | Description |
|------|-------------|
| `check_sample_config` | Check Sample Management configuration (products, inventory, locations, batches, limits, mobile cache) |

**CORRECT object names:** `Product2`, `LifeSciMarketableProduct`, `Location`, `ProductionBatch`, `ProductItem`, `ProductBatchItem`, `InventoryOperation`, `ProductRequest`, `InventoryCountAssessment`, `ProductDisbursement`, `ProviderSampleLimit`.
**WRONG names (DO NOT USE):** `SampleTransaction__c`, `SampleInventory__c`, `SampleLimit__c`, `SampleProduct__c`, `SampleLot__c`.

#### Account Management Tools

| Tool | Description |
|------|-------------|
| `check_account_config` | Check Account Management configuration (accounts, providers, addresses, licenses, affiliations, DCR, mobile cache) |

**CORRECT object names:** `Account`, `HealthcareProvider`, `ContactPointAddress`, `BusinessLicense`, `ProviderAffiliation`, `ProviderAcctTerritoryInfo`, `LifeSciDataChgDefMngFld`, `UserAdditionalInfo`.
**WRONG names (DO NOT USE):** `HealthcareProvider__c`, `ContactPointAddress__c`, `BusinessLicense__c`, `ProviderAffiliation__c`, `AccountAddress__c`.

#### Activity Plan Tools

| Tool | Description |
|------|-------------|
| `check_activity_plan_config` | Check Activity Plan configuration (time periods, plans, territories, goals, measures, product goals, mobile cache) |
| `check_briefings_config` | Check Briefings (Daily Podcasts) configuration (toggle, permissions, flows, content definitions, DB Schema, mobile cache) |
| `check_eppv_config` | Check Account Compliance (EPPV/MID) configuration: Care Programs and products, compliance Action Plans (target HCO, cycles generated), the four cloned flows, the 11 DB Schema records, the `standard-AccountCompliance` tab, the `AssociateCareProgram` quick action, mobile cache; optional `profileName` requires assignment to that profile |
| `check_om_config` | Check Order Management (quoted orders, Store Check) configuration by running every Order Management known cause in `knowledge/troubleshooting/known-causes.yaml` that has a check (`src/tools/om-config.ts`), so it agrees with `diagnose_lsc_issue`: DB Schema pairs half assigned, schedules with no EffectiveFrom, pricing recipe mappings, `StagePathPermissionsHandler`, the Submitted stage lock, unpublished Quote product alignments, quote owners with no manager, locked stages with no View Line Items, Store Check visit routing; lists the causes it can't check. `health_check` adds an Order Management section when the org has a Quote product alignment |
| `plan_om_pricing_setup` | Plan an Order Management pricing setup (release 264: products, list prices in every active currency, category link, Quote and Visit product alignments, Range or Slab volume tiers) against an org without changing it: per product, what would be reused, created or refused (`src/tools/om-pricing-setup.ts`). Read-only |
| `simulate_om_pricing` | Evaluate the active pricing procedure for every volume tier band edge of a pricing setup spec and compare each net unit price with the value the bands imply. Saves nothing. Read-only |
| `verify_om_pricing_setup` | Check products end to end for 'not showing on the iPad' or 'priced at list': active product, selling model option, category, price entries per currency, Quote and Visit alignments readable by the rep, assortment, tier counts and dates, newest mobile cache status. Read-only |
| `apply_om_pricing_setup` | Apply an Order Management pricing setup (release 264): products, price entries per currency, category link, Quote and Visit alignments with rep shares, Range or Slab tiers, decision-table refresh (`src/tools/om-pricing-setup-write.ts`). Re-plans and refuses on conflicts, backs up first, never deletes, no cache regeneration. Sandbox only unless `orgKind: test`. Write |
| `retire_om_pricing_setup` | Retire pricing setup for product codes: end-date open tiers, deactivate price entries and products, refresh decision tables. Never deletes. Sandbox only unless `orgKind: test`. Write |

**CORRECT object names:** `ActivityPlan`, `ActivityPlanTerritory`, `TimePeriod`, `ProviderActivityGoal`, `ProviderActivityGoalMeasure`, `PrvdActvtyGoalMeasureProdt`, `ProviderAcctTerritoryInfo`.
**WRONG names (DO NOT USE):** `ActivityPlan__c`, `ProviderActivityGoal__c`, `AccountGoal__c`, `TimePeriod__c`, `GoalMeasure__c`.

#### Territory Alignment Tools

| Tool | Description |
|------|-------------|
| `check_territory_config` | Check Territory Alignment configuration (territory model, territories, explicit assignments, geo rules, affiliation rules, ProviderAcctTerritoryInfo) |

**CORRECT object names:** `Territory2`, `Territory2Model`, `ObjectTerritory2Association`, `TerrGeoAssignmentRule`, `TerrProvAffilAssignRule`, `ProviderAcctTerritoryInfo`.
**WRONG names (DO NOT USE):** `AccountTerritory__c`, `TerritoryAssignment__c`, `TerritoryInfo__c`, `AffiliationAlignmentRule__c`, `ZipTerritory__c`.

#### User Management Tools

| Tool | Description |
|------|-------------|
| `check_user_config` | Check user management configuration (package licenses, PSL capacity, permission set assignments, profiles, roles, territory-user associations) |
| `list_users` | List active users with filters (by profile, permission set, territory, or find users without territories/PSLs) |
| `list_permission_sets` | List LSC permission sets and PSLs with assignment counts and capacity |
| `assign_permission_set` | Assign a permission set to one or more users by label/API name |
| `unassign_permission_set` | Remove a permission set assignment from one or more users |

**CORRECT object names:** `User`, `Profile`, `UserRole`, `PermissionSet`, `PermissionSetAssignment`, `PermissionSetLicense`, `PermissionSetLicenseAssign`, `UserTerritory2Association`, `PackageLicense`.
**WRONG names (DO NOT USE):** `User__c`, `UserProfile__c`, `PermissionSetAssignment__c`, `PSLAssignment__c`, `LicenseAssignment__c`, `UserTerritory__c`, `RoleHierarchy__c`.

#### Validation & Audit Tools

| Tool | Description |
|------|-------------|
| `audit_mobile_config` | Run automated checks against validation rules to identify misconfigurations |
| `list_validation_groups` | List available validation groups (mobile-login-check, pre-deployment, etc.) |
| `diagnose_lsc_issue` | (`format: "json"` returns `{ items, checkedOrg, orgNote? }` like `studio_diagnose` — the form chat renders as a card; the Electron app runs it itself before the model's first round when a message reads like an error or symptom, `src-electron/engine/diagnose-first.ts`: heuristic only, skips how-to questions, build requests and slash commands, never the same text twice; a message let through only by its looser wording runs with `quietWhenEmpty`, so chat draws no card when nothing matches or the run fails; it also asks the session's model, in one cached request (8 s limit, `src-electron/engine/cause-picker.ts`), which of the known causes' titles could explain the message, and passes up to three as `suggested`: they are checked like any cause and listed as possible causes after the word matches, and any failure leaves word matching alone) Match an error message or symptom against known causes (`knowledge/troubleshooting/known-causes.yaml`, from real misconfiguration cases) and validation rules, and, with an org connected, run their checks and report which causes are in the org and the records to fix (`src/validation/diagnose.ts`). A check too involved for SOQL is a `builtin` check by `name` (`src/validation/builtin-checks.ts`): `ipad-pages` lints the 40 most recently changed unmanaged Home pages and record pages of DB Schema-synced objects with `src/studio/ipad-page-lint.ts`; `named-tab` and `named-tab-object` take the tab named in the symptom ("the Samples tab", `tabNameIn`; checks get the symptom through `executeCheck`'s `CheckContext`) and look it up in `TabDefinition` and UI Settings: a *samples_management* tab (the iPad always drops those), an inactive or unassigned UI Settings tab, no such tab, or an object tab whose object no DB Schema record syncs |

#### Health Check & Status Tools

| Tool | Description |
|------|-------------|
| `health_check` | Run a comprehensive LSC org health check (trigger handlers, PSLs, territory model, DB Schema, mobile cache) |
| `get_org_status` | Get a single dashboard view of the connected LSC org (packages, features, territory model, user count) |
| `export_config` | Export LSC configuration (Admin Console settings, DB Schema, trigger handlers, actions) as JSON |
| `import_config` | Import LSC configuration from a snapshot into a target org. Diff-driven, create + update-only (safe). Modes: `report` (diff summary, default), `ui` (local browser review/apply UI on 127.0.0.1 with checkboxes + live progress), `apply` (headless apply of a selection). Auto-backs-up the target first; never deletes/deactivates target-only records |
| `check_user_access` | Check one rep end to end for "why can't <rep> see/do X": resolves `user` (name, username, email or Id; several matches return `{ matches }` and nothing is traced); the trace includes the rep's published tab bar (`user.mobile.tabs`: `loadPublishedCore` from `src/studio/published.ts`, 60 s limit; with a feature, its tab by the feature's `tabKeywords` — shown, left off and why, or none, which skips) and optional `feature` (id or title), then returns `studio_user_trace`'s JSON plus `resolvedUser` (`src/studio/user-lookup.ts`). Read-only |
| `get_release_notes` | Get LSC release notes for a specific Salesforce release (Spring '26, Winter '26, etc.) |

#### Performance & Scalability Tools

All read-only against the org; safe in production. NFR profile format: `docs/perf-nfr-profile.example.yaml`.

| Tool | Description |
|------|-------------|
| `profile_sync_volume` | Predict per-user mobile sync volume: resolves the user's DB Schema records, substitutes WhereSoql tags per territory as the iOS app does, runs COUNT() queries; reports records per table, estimated device SOQL requests, and failing filters |
| `analyze_sync_telemetry` | Summarize real-device sync performance from `DeviceSyncSummary` (initial/delta sync p50/p90/p95, metadata download, DB size, failure rate, by network and app version, slowest syncs) |
| `run_perf_assessment` | Evaluate personas in an NFR profile (YAML) against warn/fail thresholds using both tools above; markdown pass/warn/fail report, optional JSON output |
| `simulate_initial_sync` | Simulate the network part of an iOS initial sync for one end user (authenticated in the sf CLI): user-info, metadata archive download + MD5, table list and WHERE tags as the app builds them, then per-table downloads (enhanced or legacy flow); reports records, requests, MB and seconds per table plus metadata time. Network time only; creates no records |

#### Developer & Integrator Tools

| Tool | Description |
|------|-------------|
| `run_apex` | Execute anonymous Apex code against the target org (batch jobs, data fixes, testing) |
| `bulk_create_records` | Create multiple records from a JSON array (seed data loading) |
| `bulk_update_records` | Update multiple records from a JSON array (bulk data fixes) |
| `deploy_metadata` | Deploy metadata from a local source directory to the target org |
| `retrieve_metadata` | Retrieve metadata from the target org to a local directory |

#### LSC Studio Tools (Electron GUI data)

The `studio_*` tools and how Studio works (tray, release bar, iPad preview editing, Setup, Build, Testing, chat cards) are documented in `docs/studio.md`. Read it before working on `src/studio/`, `src-renderer/components/studio/`, `src-renderer/components/chat-cards/` or Studio's IPC, and document Studio changes there, not here. The five write tools (`studio_preview_fix`, `studio_apply_fix`, `studio_publish_mobile`, `studio_publish_status`, `studio_app_deploy`) are registered only with `LSC_STUDIO_FIXES=1` and refused from chat, so writes only happen from Studio after the user confirms.

### Resources

| Resource | Description |
|----------|-------------|
| `lsc://modules` | List of all modules with documentation counts |
| `lsc://overview` | Overview of LSC4CE capabilities and architecture |

### Prompts

| Prompt | Description |
|--------|-------------|
| `lsc_implementation_checklist` | Generate implementation checklist for a module |
| `lsc_troubleshoot` | Get help troubleshooting an LSC issue |

## LSC4CE Modules (with Documentation)

| Module | Coverage | Key Topics |
|--------|----------|------------|
| **Account Management** | ✅ Full | Provider Card, Addresses, Affiliations, Ratings, Search/SBC, Data Change Requests, Business Licenses, Multi-Object Component |
| **Visit Management** | ✅ Full | Page Layout Config, Admin Console, Web & Mobile demos |
| **Sample Management** | ✅ Full | Inventory, Sample Limits Admin Setup |
| **Activity Plan** | ✅ Full | Account Goals, Weighted Plans, Product-based Plans, Shared Territory Goals, Admin Console |
| **Territory Alignment** | ✅ Admin | Admin configuration and setup |
| **User Management** | ✅ Full | Permission sets, PSLs, profiles, role hierarchy, license capacity, user provisioning |
| **Consent Management** | ✅ Demo | Demo talk track |
| **Lists & Filters** | ✅ Full | Transcript available |
| **Field Email** | ✅ Full | iPad, Web Admin, Web End User |
| **Intelligent Content** | ✅ Full | Content Management Admin, Presentation Settings, Dynamic Content, Mobile End User |
| **Home Page** | ✅ Full | Home Page configuration |
| **Calendar/TOT/Routine** | ✅ Full | Calendar, Time Off Territory, Routines, My Team |
| **Surveys** | ✅ Full | Survey configuration |
| **Product Management** | ✅ Full | Product setup and management |
| **App Alerts/Notifications** | ✅ Full | Admin + End User |
| **Next Best (NBC/NBA/NBM)** | ✅ Full | Next Best Customer, Action, Message |
| **Key Account Management** | ✅ Full | KAM Account Plans (Web & Mobile), E2E Demo |
| **Segmentation** | ✅ Admin | Admin-only configuration |
| **Workflow Management** | ✅ Demo | Generic workflow |
| **Agentforce for LSC** | ✅ Winter'26 | Agentforce enablement |
| **Data Cloud/Singularity** | ✅ Demo | TabNext Metrics, NBC Predictive Model |
| **LSC Apps** | ✅ Demo | App configuration |
| **Briefings (Daily Podcasts)** | ✅ Full | Setup, troubleshooting, mobile config, DB Schema, validation rules |
| **Mobile Metadata Cache** | ✅ Full | Programmatic generation, DB Schema configuration, DB Schema record management |
| **Starter Config** | ✅ Full | LSStarterConfig — bulk-configure trigger handlers, admin settings, DB Schema in one shot (Spring '26) |
| **Custom Scripts** | ✅ Full | Validation + checklist LWC patterns, IIFE/CodeText conventions, Locker Service gotchas, Visit Action Validation |

### Recent Additions (Oct 2026)

**Winter '27 (Release 264) official release notes** — `knowledge/release-notes/winter-27-official.md` (retrievable with `get_release_notes`, slug `winter-27-official`) covers the full Life Sciences section: new/changed objects, invocable actions, Connect API, and every feature by area. Module docs use the `release-264-*` prefix and now span 20+ modules, including new coverage for relevance-based account search, activity plan cloning/mobile review, verbal/paper consent, offline & nested custom LSC apps, the KAM and first-visit AI coding agent skills, the Content Ingestion API, Event Management trigger handlers, and Digital Verification.

### Recent Additions (Jun 2026)

**LSC4CE Value Chain Training (Engineering → Support, 15 sessions, 18 files)** — Deep support-engineering content spanning Feb 2026 → Jun 2026 across 14 modules. Topics: Sync internals, Search Before Create (internal + OneKey), Medical Inquiry multi-entity setup, KAM Account Plan deep dive, Consent Management proof + filtering, Quick & Custom Actions (Spring '26 + evergreen config guide), Validations via Custom Scripts, LSStarterConfig, Territory Alignment Jobs, Activity Plan, Activity Timeline, Visit Management (configuration + troubleshooting + side menu), Intelligent Content, Generic Workflow. Files use the `support-engineering-*` prefix (evergreen) or `release-260-*` (Spring '26-specific). Two new modules introduced: `starter-config/`, `custom-scripts/`.

### Supplementary Module Directories

Additional `knowledge/modules/` directories beyond the table above: `clinical-site-management`, `enablement-coaching`, `field-events-management`, `field-sales-rep-e2e-demo-flow`, `insdoc`, `insights`, `kam-end-to-end-demo`, `medical-inquiries`, `order-management`, `patient-services`, `provider-engagement-compliance`, `remote-engagement`, `sales-chart`, `spm-integration`.

### Technical Components
- **Data Model**: Industry objects (PersonAccount, Address, Affiliation, etc.)
- **OmniStudio**: FlexCards, OmniScripts, DataRaptors, Integration Procedures (**web app only — NOT available in LSC Mobile/iPad**)
- **Business Rules Engine**: Validation, calculations, automation
- **Analytics**: Reports, dashboards, CRM Analytics templates

### CRITICAL: LSC Mobile Constraints
- **OmniStudio components (FlexCards, OmniScripts, DataRaptors) are NOT available anywhere in the LSC Mobile app (iPad).** NEVER suggest OmniStudio as a solution for mobile customization. OmniStudio is only available on the web app.

## Project Structure

```
LSC-for-Claude/
├── .claude-plugin/           # Plugin manifest
│   └── plugin.json           # Plugin metadata (name, version, etc.)
├── skills/                   # Agent Skills (auto-invoked by Claude)
│   ├── lsc-implementation/
│   │   └── SKILL.md
│   ├── lsc-troubleshoot/
│   │   └── SKILL.md
│   ├── lsc-mobile-validation/
│   │   └── SKILL.md          # Mobile/iPad app configuration validation
│   ├── salesforce-query/
│   │   └── SKILL.md
│   └── lsc-data-model/
│       └── SKILL.md
├── commands/                 # User-invocable slash commands
│   ├── setup-plugin.md       # /lsc:setup-plugin
│   ├── soql-query.md         # /lsc:soql-query
│   ├── describe.md           # /lsc:describe
│   ├── help.md               # /lsc:help
│   ├── docs.md               # /lsc:docs
│   ├── validate-mobile.md    # /lsc:validate-mobile
│   ├── generate-metadata-cache.md  # /lsc:generate-metadata-cache
│   ├── audit.md              # /lsc:audit
│   └── open-org.md           # /lsc:open-org
├── agents/                   # Specialized subagents
│   ├── lsc-consultant.md     # Implementation consultant
│   ├── lsc-admin.md          # Administrator
│   └── lsc-developer.md      # Developer
├── .mcp.json                 # MCP server configuration
├── CLAUDE.md                 # This file
├── package.json              # Dependencies
├── tsconfig.json             # TypeScript config
├── src/                      # MCP server source
│   ├── index.ts              # MCP server entry point
│   ├── knowledge-loader.ts   # Knowledge base loader and search
│   ├── salesforce/           # Salesforce org integration
│   │   ├── index.ts          # Module exports
│   │   ├── cli.ts            # SF CLI wrapper
│   │   └── auth.ts           # Org detection, selection
│   └── validation/           # Configuration validation system
│       ├── index.ts          # Module exports
│       ├── rules-loader.ts   # YAML rule file parser
│       └── rules-executor.ts # Rule execution engine
├── scripts/
│   ├── process-docs.sh       # Convert .docx to markdown (calls process-pdfs.sh)
│   └── process-pdfs.sh       # Convert PDFs to markdown
├── documentation/            # Source documentation
│   ├── pm enablement materials/  # PM enablement (.docx files)
│   ├── official help documentation/  # Salesforce help PDFs (served live via MCP, not bundled)
│   ├── hands-on exercises/   # Training exercises (2 PDFs)
│   ├── life_sciences_dev_guide.pdf  # Developer guide (27MB)
│   ├── SE LSC Mobile Setup and Configuration Guide.pdf  # Mobile setup (7.6MB)
│   └── common_issues.md      # Troubleshooting guide
├── knowledge/                # Processed knowledge base (markdown)
│   ├── modules/              # PM enablement content (29 module directories, incl. data-cloud-data-kit)
│   ├── help/                 # Official help served live via salesforce-docs MCP (not bundled)
│   ├── guides/               # Dev guide, mobile setup guide (2 files)
│   ├── exercises/            # Hands-on training (2 files)
│   ├── troubleshooting/      # Common issues (1 file)
│   └── validation-rules/     # Configuration validation rules
│       ├── _schema.yaml      # Rule format documentation
│       └── mobile-config.yaml # Mobile configuration rules (15 rules)
└── dist/                     # Compiled JavaScript
```

## Installation & Usage

### Prerequisites
- Node.js 18+
- Claude Code 1.0.33 or later
- Salesforce CLI (auto-installed if missing)

### Build the Plugin
```bash
npm install
npm run build
```

### Load as a Plugin

**Option 1: Development mode (recommended for testing)**
```bash
claude --plugin-dir /path/to/LSC-for-Claude
```

**Option 2: Add to a marketplace for distribution**
See [Claude Code Plugin Marketplaces](https://code.claude.com/docs/en/plugin-marketplaces)

### Available Commands

Once loaded, you can use:
- `/lsc:setup-plugin` - Check setup and connect to Salesforce
- `/lsc:soql-query <soql>` - Run a SOQL query
- `/lsc:describe <object>` - Describe a Salesforce object
- `/lsc:help <topic>` - Search LSC documentation by topic
- `/lsc:docs` - Browse LSC documentation by category

### Available Agents

Invoke specialized agents with `/agents`:
- `lsc:lsc-consultant` - Implementation consulting
- `lsc:lsc-admin` - Administration tasks
- `lsc:lsc-developer` - Development tasks

### Salesforce Org Setup

When you first use the plugin:

1. **Check setup status**: Run `/lsc:setup-plugin`
2. **Install SF CLI** (if needed): The plugin offers to install it
3. **Authenticate to your org**: `sf org login web --alias my-lsc-org`
4. **Select target org**: Use `set_target_org` if you have multiple orgs

```
┌─────────────────────────────────────────────────────────────┐
│                    Plugin Setup Flow                         │
├─────────────────────────────────────────────────────────────┤
│  1. Check if SF CLI exists                                  │
│     ├─ Yes → Check for authenticated orgs                   │
│     └─ No  → Offer to install via npm                       │
│                                                              │
│  2. Check for authenticated orgs                            │
│     ├─ Found → Auto-select or let user choose               │
│     └─ None  → Guide through sf org login web               │
│                                                              │
│  3. Ready to use!                                           │
│     • Use /lsc:* commands                                   │
│     • Query LSC data                                        │
│     • Get implementation guidance                           │
└─────────────────────────────────────────────────────────────┘
```

### Development
```bash
npm run dev      # Run with hot reload
npm run test     # Run tests
npm run lint     # Lint code
npm run verify   # Run every CI check locally (lint, prettier, typechecks, tests, bundle sync, smoke test) — run before pushing
```

`mcp-server/index.mjs` is a committed build artifact. After changing anything under `src/`, run `npm run bundle` and commit the result, or CI's bundle-sync check fails.

## Development Guidelines

### Code Style
- TypeScript with strict mode
- ESLint + Prettier for formatting
- Conventional commits for version control

### Adding New Content
1. **New object docs**: Add to `knowledge/objects/{ObjectName}.md`
2. **New patterns**: Add to `knowledge/patterns/{pattern-name}.md`
3. **New tools**: Implement in `src/tools/` and register in `src/index.ts`

### Salesforce calls in large orgs
- **One API version per org** (`src/salesforce/api-version.ts`): every URL and manifest that names a version asks `orgApiVersion(org)` / `dataPath(org, rest)` (cli.ts) or the direct path's credentials — the version pinned for the org's instance host, else the newest the org reports (`sf org display`'s `apiVersion`, read once per org), else `FALLBACK_API_VERSION` (67.0). Never hard-code `v6x.0`. Pins are keyed by instance host, so aliases and test-user token logins (`createTokenSession`) share them; while one is pinned, sf CLI calls get `SF_ORG_API_VERSION` (not `sf org` commands, which read the login). In the Electron app the status bar's right end shows the selected org's version ("API 68.0") and its menu pins another for that org (`StatusBar.tsx`, `hooks/useApiVersion.ts`, `apiVersion:get/set` IPC calling `studio_api_version` / `studio_set_api_version` on the org's server); the choice is saved per org in settings.json `apiVersions` (lowercased username, `src-electron/api-version.ts`) and pinned again whenever that org's MCP server starts (`createOrgClient`). The LWC compiler keeps its own version (66, `@lwc/shared`'s highest) in `src/studio/lwc/compile.ts`, and the temporary sfdx project's `sourceApiVersion` is the fallback.
- **Checking the target org reads the sf CLI's own logins** (`listOrgs({ connectionStatus: false })` runs `sf org list auth`: local files, no org contacted, tokens redacted). `sf org list`, even with `--skip-connection-status`, asks every Dev Hub for its scratch orgs and can take minutes with many logins, longer than a tool call may wait. Every tool's connection check (`probeCli` in `src/salesforce/auth.ts`) and `set_target_org` use it; an org is matched by its username or any of its aliases (`orgNamed`), and a listing that fails keeps the target already set (`orgListError`). `set_target_org` answers every failure with `isError`, and the Electron app stops a server whose `set_target_org` failed (`targetServer`, `src-electron/mcp/org-target.ts`) rather than let it fall back to the sf CLI's default org; the next call starts it again.
- **Direct calls name their client** (`src/salesforce/client-id.ts`): every REST and Tooling call from `src/salesforce/direct.ts` sends `Sforce-Call-Options: client=LSCforClaude` (`RozForLSC` when the Electron app starts the server with `LSC_CLIENT=roz`, in `src-electron/mcp/client.ts`), and Metadata API SOAP calls send the same name in `CallOptions`, so admins can find them in API usage and Event Monitoring (`CLIENT_NAME`). Calls through the sf CLI carry the CLI's name; test-user logins stay identical to the LSC mobile app.
- **Every sf call goes through one limiter** (`src/salesforce/limiter.ts`, `LSC_SF_CONCURRENCY`, default 6): `execSfCommand` and `apiRequest` hold a slot only around the leaf call, so nested fan-out can't deadlock. Don't spawn `sf` yourself.
- **sf commands run in their own process group, so stopping one stops what it started.** The `sf` launcher starts node without `exec`, so killing the process Roz or the server started leaves the one doing the work running and holding the output pipes. On macOS and Linux each command is its own process group, and a stop sends the group SIGTERM, then SIGKILL after 2 s. In the Electron main process sf runs through `src-electron/sf-process.ts` (`execSf`, `spawnSf`, `stopSf`): a timeout, a replaced login and quitting (`stopAllSf` on `will-quit`, which Ctrl-C reaches too) stop the group, and once Roz is quitting nothing new starts and nothing more answers. In the MCP server it's `src/salesforce/sf-process.ts` (`spawnSf`, used by `cli.ts` for CLI calls, REST calls through the CLI and downloads): a timeout stops the group so the call answers at once and frees its limiter slot (`ranPastTimeout` tells a timeout from a failure), and on SIGTERM, SIGINT or SIGHUP the server stops its commands, waiting up to 2 s, and ends by the same signal (`stopSfWhenExiting`, called first in `src/index.ts`). Electron's quit ends utility processes without running their code, so Roz stops its MCP servers before it quits (`stopMcpServers` on `will-quit` through `holdQuitFor`, `src-electron/quit-guard.ts`; each transport waits at most 3 s for its server to exit). `stopAll` closes the pool, so a tool call arriving during the quit starts no new server, and stopping a server that is still starting waits for it and closes it (`McpClient.stop`).
- **SOQL and REST GETs try a direct REST path first** (`src/salesforce/direct.ts`): the sf CLI's own login (`sf org auth show-access-token` — `sf org display` now redacts tokens; `readOrgLogin`) over keep-alive `fetch`, paging `nextRecordsUrl`, ~10× faster than spawning `sf`. Tokens only go to the org's https instance URL; anything it can't do (no token, network/proxy/TLS trouble, URLs over 15,000 chars) falls back to the CLI, and a network failure turns it off for that org for the session. `LSC_SF_DIRECT=0` turns it off.
- **Admin Console writes skip the CLI too** (`directToolingWrite` in `src/salesforce/direct.ts`, used by `createToolingRecord` / `updateToolingRecord` / `deleteToolingRecord`): `LifeSciConfigRecord`, `LifeSciConfigFieldValue`, `LifeSciConfigAssignment` and `LifeScienceTriggerHandler` go over Tooling `sobjects` REST with the same login (ids checked, the shared reads dropped). A create is never sent twice: a POST isn't retried on a 5xx, and a connection lost during one is reported as a failure (check the org), not re-sent through the CLI; updates and deletes retry like reads. Other types, or no direct login, use the CLI. `test/unit/salesforce/direct-tooling-write.test.ts`.
- **Metadata retrieves and deploys of the types Studio edits skip the CLI too** (`src/salesforce/direct-metadata.ts`, used by `retrieveMetadata` / `deployMetadata`): Layout, FlexiPage, Profile, CustomApplication, CompactLayout and ListView go over the Metadata API's SOAP endpoint with the same login, polled every 200 ms–1 s, read and written in the CLI's source format (one-file types byte-identical; compact layouts and list views unwrapped from / wrapped into their object's file). Other types, or a deploy folder with other files, use the CLI; a deploy that started is never re-sent through the CLI. **A single FlexiPage, CompactLayout or CustomApplication is written first through the Tooling API** (`src/salesforce/tooling-metadata.ts`: the source XML converted by a strict schema allowlist to Tooling `Metadata` JSON, `PATCH /tooling/sobjects/<Type>/<Id>` via `directToolingPatch`, then a read-back that must equal what was sent; about 2-6x faster than the deploy). It is used only on sandbox, trial and Developer Edition orgs (not production), never for `checkOnly`, and returns null — the Metadata API deploy runs instead — for managed or namespaced items, XML with elements it has no mapping for, file-asset references (`{[devName:...]}`), a Tooling error (including datasource validation) and a read-back mismatch. Layout, Profile and ListView stay on the Metadata API. `LSC_SF_TOOLING_WRITES=0` turns it off. `describeSObject` reads REST directly, and an expired `sf org list` probe is served while a new one runs.
- **Queries never truncate silently.** `runSoqlQuery` reads at most `maxRows` (default 50,000) and sets `truncated` when more matched; Studio's `query()` (`src/studio/helpers.ts`) throws `QueryTruncatedError` then unless `allowTruncated`. Use `COUNT()` / `countGroupedBy` (IN-list chunks, under the 2,000-group aggregate limit) instead of reading rows to count them, and announce any cap with `showingNote`. A query that runs past its timeout reports `timedOut`; readiness turns it into "couldn't check". `LSC_SF_MAX_QUERY_ROWS` lowers the cap for every query, to rehearse a large org's truncation paths on a small one.
- **Readiness data checks sample, they never scan.** A data check reads a fixed set of rows from the reps' side (e.g. 500 active `ProviderAcctTerritoryInfo` rows, 500 active plans, inventory locations) with a plain filter, `LIMIT 500` and no `ORDER BY` on a non-indexed field, then looks related records up by Id (`queryByIds` / `countGroupedBy` in `src/studio/helpers.ts`) and finds what's missing in TypeScript — never `NOT IN (SELECT …)`, whole-table `COUNT()` or `MAX()`. "Is it used" is `SELECT Id … LIMIT 1`; counts are allowed inside a `CreatedDate` window or over small configuration tables; sizing a table uses `/limits/recordCount`. Every detail ends with what it covered ("Checked all 30 HCPs in territories." / "Checked a sample of 500, not every one in the org."), so a pass never reads as "the whole org is clean". Reference: `readiness/features/accounts.ts`. Boards follow the same rule: a table total is `approxCount` (storage statistics, else one-row probe — "About 725 records"), activity counts take a `CreatedDate` window ("in the last 30 days"), and a grouped count that may not finish (accounts per territory, skipped above 1M assignments) is optional — the surface shows the rest with a note.
- **Sync volume is never "pass" when incomplete**: tables whose count failed, timed out or hit a cap are `lowerBound` / `sourceFailed` / `timed-out`, the metric is `incomplete` (rolls up to warn) and reports say how many tables couldn't be counted.
- **The published iPad's live data says what it couldn't read.** Each native screen has 90 s (`SCREEN_TIMEOUT_MS` in `src/studio/screens/index.ts`), the records step 60 s. The Reports tab and report results are not part of the preview load: the tab's tree is read when it is first opened (`studio_ipad_reports`, `ReportsTab` in `IpadReports.tsx`) and a report is run when the rep opens it (`studio_report_data`, `ReportViewer.tsx`), each with its own loading state and an error with Retry (`useLazyStudio.ts`). Screen reads fail soft through `softFail` (`src/studio/screens/context.ts`), which records a `ctx.note` only for scale errors (`isScaleError`: truncation, timeouts, limits, network) — a missing object stays silent. Notes come back as `dataNotes`, shown under the preview, and a load with notes isn't cached. Account-list, NBC and Activity Plans filter members are counted on the server with a semi-join on the Account sync filter (`heldMembers` in `screens/accounts.ts`; filters that already have a semi-join, or objects the org won't take as one, read at most 20,000 membership rows and say the count is a minimum), keeping the first 2,000 member ids by name. The Accounts sidebar reads at most 2,000 own and 2,000 others' lists and counts the first 100; the Calendar's accounts pane holds the first 2,000 by name; the Reports tab (read on open) reads the first 10,000 reports. `studio_ipad_published` gets 8 minutes over IPC.
- **Short shared reads** (`src/config/read-cache.ts`): Admin Console categories, territories and the flow list are shared for 60 s by concurrent Studio surfaces; any write through `execSfCommand` / `apiRequest` drops them.
- **The app's Studio cache** (`studio-cache.ts`, policy in `studio-cache-policy.ts`) keeps results for 24 h (Sync health and Check a rep's sync for 1 h — `ttlFor`) and at most 400 rows, never keeps results cut short by something transient (timeouts, truncation, network errors — a missing object is the org's answer and is kept), `studio:call` returns `cachedAt` with each result (shown as "Updated 12 min ago" by `ui/UpdatedAgo.tsx` beside Sync health's and Check a rep's sync's Refresh), and identical concurrent `studio:call`s share one load (`in-flight.ts`). Long lists render the first 200 with "Show N more" (`ui/Limited.tsx`).

### Testing
- Unit tests for all tools
- Validate documentation accuracy against Salesforce docs
- Test with real LSC sandbox when possible

## Resources

- [Salesforce LSC Documentation](https://help.salesforce.com/s/articleView?id=sf.health_life_sciences.htm)
- [Official Salesforce CLI MCP](https://github.com/salesforcecli/mcp)
- [MCP Specification](https://modelcontextprotocol.io/)
- [OmniStudio Documentation](https://help.salesforce.com/s/articleView?id=sf.omnistudio.htm)
