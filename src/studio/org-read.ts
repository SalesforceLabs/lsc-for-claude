/**
 * One read from the connected org's REST API, for the Electron app's guided
 * setup runner: its first steps read settings, preferences and records that no
 * dedicated tool covers.
 *
 * GET only, on a short list of API paths (`ORG_READ_PATHS`), against the
 * server's own org at its API version (`dataPath`). It never changes the org:
 * other methods don't exist here, Tooling `executeAnonymous` and the other
 * paths that act are not on the list, and SOQL `FOR UPDATE` / `FOR VIEW` /
 * `FOR REFERENCE` (which lock records or mark them viewed) is refused.
 * Salesforce's own errors come back as answers (`ok: false`), so a read that
 * fails on purpose — `CurrencyType` on a single-currency org — is a finding.
 * A response over `ORG_READ_MAX_BYTES`, or one that isn't JSON, is refused
 * whole: half a JSON document can't be read.
 */

import { apiRequest, dataPath, type CliResult } from "../salesforce/cli.js";

/** API paths that can be read, as leading path segments under `/services/data/v<version>/`. */
export const ORG_READ_PATHS: readonly (readonly string[])[] = [
  ["query"],
  ["queryAll"],
  ["sobjects"],
  ["tooling", "query"],
  ["tooling", "sobjects"],
  ["headless", "metadata"],
  ["metadata", "deployRequest"],
  ["setup", "org"],
  ["connect"],
  ["ui-api"],
  ["tabs"],
];

/** Largest answer returned, in bytes of JSON (an LSC org's Account describe or tab list is under 1 MB). */
export const ORG_READ_MAX_BYTES = 5 * 1024 * 1024;

export type ReadPath = { ok: true; path: string } | { ok: false; error: string };

export type OrgReadResult =
  | { ok: true; version: string; path: string; bytes: number; data: unknown }
  | { ok: false; version: string; path: string; error: string; timedOut?: boolean };

export interface OrgReadDeps {
  versionedPath: (org: string, rest: string) => Promise<string>;
  get: (endpoint: string, org: string) => Promise<CliResult<unknown>>;
}

const realDeps: OrgReadDeps = {
  versionedPath: dataPath,
  get: (endpoint, org) => apiRequest<unknown>(endpoint, "GET", undefined, org),
};

const VERSIONED = /^\/services\/data\/v\d{2,3}\.\d\/(.*)$/;
const SOQL_PATHS = new Set(["query", "queryAll", "tooling/query"]);
const LOCKS_OR_VIEWS = /\bFOR\s+(UPDATE|VIEW|REFERENCE)\b/i;
/** SOQL string literals, so a value like 'Ready for view' isn't read as a clause. */
const SOQL_STRING = /'(?:[^'\\]|\\.)*'/g;
const pathList = (): string => ORG_READ_PATHS.map((p) => p.join("/")).join(", ");

/**
 * The path to read, relative to `/services/data/v<version>/` (`query?q=…`), or
 * refused with why. A full `/services/data/vNN.N/…` path, such as a query's
 * `nextRecordsUrl`, is taken without its version: reads use the org's.
 * `params` are added to the query string, encoded here.
 */
export function parseReadPath(input: string, params: Record<string, string> = {}): ReadPath {
  const raw = input.trim();
  if (!raw)
    return {
      ok: false,
      error: 'Give a path, e.g. query with params { q: "SELECT Id FROM Account LIMIT 1" }.',
    };
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("//")) {
    return { ok: false, error: "Give a path in the org's API, not a full URL." };
  }
  let rest: string;
  const versioned = VERSIONED.exec(raw);
  if (versioned) rest = versioned[1];
  else if (raw.startsWith("/services/")) {
    return { ok: false, error: "Only paths under /services/data/v<version>/ can be read." };
  } else rest = raw.replace(/^\/+/, "");

  const q = rest.indexOf("?");
  const pathPart = q < 0 ? rest : rest.slice(0, q);
  let search = q < 0 ? "" : rest.slice(q + 1).replace(/ /g, "%20");
  if (/[#\\\u0000-\u001f\u007f]/.test(search))
    return { ok: false, error: "The query string has a character that can't be sent." };

  const segments = pathPart.split("/");
  if (segments.length > 1 && segments[segments.length - 1] === "") segments.pop();
  for (const seg of segments) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return { ok: false, error: `"${seg}" isn't valid URL encoding.` };
    }
    if (
      !decoded ||
      decoded === "." ||
      decoded === ".." ||
      /[/\\\s\u0000-\u001f\u007f]/.test(decoded)
    ) {
      return {
        ok: false,
        error: `The path has an empty, "." or ".." part or a character that can't be in one.`,
      };
    }
  }
  if (!ORG_READ_PATHS.some((prefix) => prefix.every((p, i) => segments[i] === p))) {
    return {
      ok: false,
      error: `${segments.slice(0, 2).join("/")} isn't a path this tool reads. It reads: ${pathList()}.`,
    };
  }

  const extra = Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
  if (extra) search = search ? `${search}&${extra}` : extra;

  if (SOQL_PATHS.has(segments.slice(0, segments[0] === "tooling" ? 2 : 1).join("/"))) {
    // With two q's Salesforce might run the one not checked, so allow only one.
    const queries = new URLSearchParams(search).getAll("q");
    if (queries.length > 1) return { ok: false, error: "Give one q, not several." };
    const soql = (queries[0] ?? "").replace(SOQL_STRING, "''");
    if (LOCKS_OR_VIEWS.test(soql)) {
      return {
        ok: false,
        error:
          "FOR UPDATE, FOR VIEW and FOR REFERENCE change records (lock them or mark them viewed); leave it out.",
      };
    }
  }
  return { ok: true, path: segments.join("/") + (search ? `?${search}` : "") };
}

/** Salesforce's error list (`[{ errorCode, message }]`), which the sf CLI can hand back as a successful answer. */
function errorList(data: unknown): string | null {
  if (!Array.isArray(data) || data.length === 0) return null;
  const parts = data.map((e) =>
    e && typeof e === "object" && typeof (e as { errorCode?: unknown }).errorCode === "string"
      ? `${(e as { errorCode: string }).errorCode}: ${String((e as { message?: unknown }).message ?? "")}`.trim()
      : null
  );
  return parts.every((p) => p !== null) ? parts.join("; ") : null;
}

/** Read `path` (already checked by `parseReadPath`) from `org`. */
export async function orgRead(
  org: string,
  path: string,
  deps: OrgReadDeps = realDeps
): Promise<OrgReadResult> {
  const endpoint = await deps.versionedPath(org, `/${path}`);
  const version = /\/v(\d+\.\d+)\//.exec(endpoint)?.[1] ?? "";
  const res = await deps.get(endpoint, org);
  if (!res.success) {
    return {
      ok: false,
      version,
      path: endpoint,
      error: res.error || "The read failed.",
      ...(res.timedOut ? { timedOut: true } : {}),
    };
  }
  const sfError = errorList(res.data);
  if (sfError) return { ok: false, version, path: endpoint, error: sfError };
  if (typeof res.data === "string") {
    return {
      ok: false,
      version,
      path: endpoint,
      error: "The org didn't answer with JSON; this tool returns JSON only.",
    };
  }
  const bytes = Buffer.byteLength(JSON.stringify(res.data ?? null), "utf8");
  if (bytes > ORG_READ_MAX_BYTES) {
    return {
      ok: false,
      version,
      path: endpoint,
      error: `The answer is ${(bytes / 1048576).toFixed(1)} MB, over the ${ORG_READ_MAX_BYTES / 1048576} MB limit. Ask for less (fewer fields, a LIMIT, one record).`,
    };
  }
  return { ok: true, version, path: endpoint, bytes, data: res.data ?? null };
}
