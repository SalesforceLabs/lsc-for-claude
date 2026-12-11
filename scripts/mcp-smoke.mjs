#!/usr/bin/env node
// Smoke-test the committed MCP bundle the way Claude Code's plugin loader runs
// it: spawn `node ${CLAUDE_PLUGIN_ROOT}/mcp-server/index.mjs` with the plugin
// root as both CLAUDE_PLUGIN_ROOT and cwd (mirroring .mcp.json), then drive a
// real newline-delimited JSON-RPC session over stdio.
//
// This catches the failure class the bundle-drift check cannot: a bundle that
// is perfectly in sync yet still refuses to connect — it crashes on startup,
// pollutes stdout (corrupting the JSON-RPC stream -> "-32000 Connection
// closed"), returns no tools, or runs but can't find the knowledge folder (a
// path that holds in dist/ but not in the one-file bundle: the tools then answer
// with nothing found instead of failing). Fast, deterministic, no Salesforce org.
//
// Exits 0 on success, 1 on any failure (with a GitHub-Actions ::error:: line).

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bundle = resolve(root, "mcp-server/index.mjs");

// Match the CI bundle-drift step: no committed bundle on this branch -> skip.
if (!existsSync(bundle)) {
  console.log("No committed bundle at mcp-server/index.mjs; skipping MCP smoke test.");
  process.exit(0);
}

let finished = false;
const fail = (msg) => {
  if (finished) return;
  finished = true;
  console.error(`::error::MCP smoke test failed: ${msg}`);
  child.kill("SIGKILL");
  process.exit(1);
};

const child = spawn("node", [bundle], {
  cwd: root,
  env: { ...process.env, CLAUDE_PLUGIN_ROOT: root },
  stdio: ["pipe", "pipe", "pipe"],
});

let err = "";
child.stderr.on("data", (d) => (err += d));
// A server must stay alive; a premature exit is the "-32000" symptom.
child.on("exit", (code, sig) =>
  fail(`server exited early (code=${code}, signal=${sig}). stderr:\n${err.slice(0, 1500)}`)
);
child.on("error", (e) => fail(`could not spawn server: ${e.message}`));

const send = (obj) => child.stdin.write(JSON.stringify(obj) + "\n");

// Every stdout line must be valid JSON-RPC. Any stray print (a stray
// console.log, a banner, a warning) corrupts the stream and breaks clients.
const replies = new Map();
const waiting = new Map();
let buffered = "";
child.stdout.on("data", (d) => {
  buffered += d;
  let nl;
  while ((nl = buffered.indexOf("\n")) >= 0) {
    const line = buffered.slice(0, nl);
    buffered = buffered.slice(nl + 1);
    if (!line.trim()) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      fail(
        `non-JSON text on stdout (would corrupt JSON-RPC): ${JSON.stringify(line.slice(0, 200))}`
      );
    }
    if (msg.id === undefined) continue;
    replies.set(msg.id, msg);
    waiting.get(msg.id)?.(msg);
  }
});

let nextId = 1;
const request = (method, params, ms = 15000) => {
  const id = nextId++;
  return new Promise((done) => {
    const timer = setTimeout(
      () => fail(`no reply to ${method} in ${ms / 1000}s. stderr:\n${err.slice(0, 1500)}`),
      ms
    );
    waiting.set(id, (msg) => {
      clearTimeout(timer);
      done(msg);
    });
    send({ jsonrpc: "2.0", id, method, params });
  });
};

/** Calls a tool and returns its text, failing on an error reply. */
const callTool = async (name, args = {}) => {
  const msg = await request("tools/call", { name, arguments: args });
  if (msg.error) fail(`${name} returned an error: ${JSON.stringify(msg.error).slice(0, 500)}`);
  return (msg.result?.content ?? []).map((c) => c.text ?? "").join("\n");
};

/** Parses a tool's JSON text, failing with the text when it isn't JSON. */
const parsed = (name, text) => {
  try {
    return JSON.parse(text);
  } catch {
    fail(`${name} didn't return JSON: ${text.slice(0, 300)}`);
  }
};

// Tools that need no org, one per folder of knowledge/ the server reads at run time. Each
// fails when the folder isn't found, so a bundle that resolves knowledge/ from the wrong
// place can't pass.
const KNOWLEDGE_CHECKS = [
  {
    what: "validation rules (knowledge/validation-rules)",
    name: "list_validation_groups",
    ok: (text) => text.startsWith("# Available Validation Groups"),
  },
  {
    what: "known causes (knowledge/troubleshooting/known-causes.yaml)",
    name: "diagnose_lsc_issue",
    args: {
      symptom: "No such column 'LastModifiedDate' on entity 'ContentDocumentLink'",
      checkOrg: false,
      format: "json",
    },
    ok: (text, name) => parsed(name, text).items?.some((i) => i.kind === "cause"),
  },
  {
    what: "release notes (knowledge/release-notes)",
    name: "get_release_notes",
    ok: (text) => text.startsWith("# Available LSC Release Notes"),
  },
  {
    what: "starter apps (knowledge/app-starters)",
    name: "studio_app_starters",
    ok: (text, name) => parsed(name, text).starters?.length > 0,
  },
  {
    what: "module docs (knowledge/modules)",
    name: "list_lsc_modules",
    ok: (text) => /order-management/i.test(text),
  },
];

const timeout = setTimeout(() => fail("took longer than 60s"), 60000);

const init = await request("initialize", {
  protocolVersion: "2024-11-05",
  capabilities: {},
  clientInfo: { name: "ci-smoke", version: "1.0" },
});
if (!init.result?.serverInfo)
  fail(
    `no valid initialize response: ${JSON.stringify(init).slice(0, 800)}\nstderr:\n${err.slice(0, 800)}`
  );
send({ jsonrpc: "2.0", method: "notifications/initialized" });

const list = await request("tools/list", {});
if (!Array.isArray(list.result?.tools))
  fail(`tools/list returned no valid result: ${JSON.stringify(list).slice(0, 800)}`);
const toolCount = list.result.tools.length;
if (toolCount === 0) fail("tools/list returned 0 tools.");
const names = new Set(list.result.tools.map((t) => t.name));

for (const check of KNOWLEDGE_CHECKS) {
  if (!names.has(check.name)) fail(`tool ${check.name} isn't registered.`);
  const text = await callTool(check.name, check.args);
  if (!check.ok(text, check.name))
    fail(
      `${check.name} found no ${check.what}. It answered:\n${text.slice(0, 600)}\nstderr:\n${err.slice(0, 800)}`
    );
}

finished = true;
clearTimeout(timeout);
child.kill("SIGKILL");
console.log(
  `MCP smoke test passed: initialize OK, tools/list returned ${toolCount} tools, ${KNOWLEDGE_CHECKS.length} knowledge folders found.`
);
process.exit(0);
