import type { ChildProcess } from "child_process";
import type { OrgRole } from "./org-roles.js";
import { execSf, spawnSf, stopSf, wasStopped } from "./sf-process.js";

/**
 * The sf CLI connections the app can work in. A connection is a username on an org;
 * several aliases can point at the same org, so sessions and saved items are tied to
 * the connection's username, which is what every sf command runs as.
 */

/** What kind of org a connection is on, so the UI can mark the ones that need care. */
export type OrgKind = "production" | "sandbox" | "scratch" | "developer" | "trial";

export interface SfOrg {
  alias?: string;
  username: string;
  orgId: string;
  instanceUrl: string;
  isDefault?: boolean;
  kind: OrgKind;
  /** False when the sf CLI can't refresh the login (expired, org deleted, domain gone). */
  connected: boolean;
  /** The sf CLI's connection status when it isn't "Connected". */
  status?: string;
  /** Whether it's an LSC admin, once checked (`org-roles.ts`). */
  role?: OrgRole;
}

/** The org a session or saved item belongs to, as recorded when it was tied to it. */
export interface OrgRef {
  username: string;
  /** The alias (or username) the connection had then, shown if the connection is gone. */
  label: string;
  orgId?: string;
  instanceUrl?: string;
}

/** The value Settings stores for an org (`sfTargetOrg`) and the MCP server is targeted with. */
export const orgKey = (o: { alias?: string; username: string }) => o.alias || o.username;

export const matchesOrg = (o: { alias?: string; username: string }, key: string) =>
  o.alias?.toLowerCase() === key.toLowerCase() || o.username.toLowerCase() === key.toLowerCase();

export const sameUsername = (a?: string | null, b?: string | null) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase();

export const toOrgRef = (o: SfOrg): OrgRef => ({
  username: o.username,
  label: orgKey(o),
  orgId: o.orgId || undefined,
  instanceUrl: o.instanceUrl || undefined,
});

/**
 * Classify an org from its sf CLI flags, edition, trial expiry and My Domain host. Trial and
 * Developer Edition orgs report `isSandbox: false`; the sf CLI's `trailExpirationDate` (its
 * spelling) and `orgEdition` tell them apart from production whatever their host, as Studio's
 * `isProductionOrg` does from the Organization record. The host is the fallback when those are
 * missing (the sf CLI hasn't read them yet).
 */
export function orgKind(o: {
  instanceUrl?: string;
  isSandbox?: boolean;
  isScratch?: boolean;
  trialExpirationDate?: string | null;
  orgEdition?: string | null;
}): OrgKind {
  let host = "";
  try {
    host = new URL(o.instanceUrl ?? "").host.toLowerCase();
  } catch {
    // No usable URL: fall back to the flags.
  }
  if (o.isScratch || host.includes(".scratch.")) return "scratch";
  if (o.isSandbox || host.includes(".sandbox.") || /--[a-z0-9]+\.(sandbox\.)?my\./.test(host)) return "sandbox";
  if (o.orgEdition === "Developer Edition" || host.includes(".develop.") || host.includes("-dev-ed.")) return "developer";
  if (o.trialExpirationDate || host.startsWith("trailsignup-") || host.includes(".trailblaze.")) return "trial";
  return "production";
}

/** Kinds read from each org's Organization record (by the role check), by 15-character org Id. */
let orgKinds: Record<string, OrgKind> = {};

/** Use these kinds over what the sf CLI's saved logins suggest; see `OrgRoles`. */
export function setOrgKinds(kinds: Record<string, OrgKind>): void {
  orgKinds = kinds;
}

/**
 * `orgs` with the kind each org's own record gave. A scratch org stays scratch: its record reads
 * like a trial's.
 */
export function withOrgKinds(orgs: SfOrg[], kinds: Record<string, OrgKind> = orgKinds): SfOrg[] {
  return orgs.map((o) => {
    const kind = o.orgId ? kinds[o.orgId.slice(0, 15)] : undefined;
    return kind && o.kind !== "scratch" && kind !== o.kind ? { ...o, kind } : o;
  });
}

const withKinds = (list: OrgList): OrgList => (list.error ? list : { ...list, orgs: withOrgKinds(list.orgs) });

/** Parse `sf org list --json` into one entry per username. */
export function parseOrgList(stdout: string): SfOrg[] {
  const data = JSON.parse(stdout);
  const orgs: SfOrg[] = [];
  const seen = new Set<string>();
  /** Connections whose record says what the org is (edition, trial expiry or sandbox flag). */
  const described = new Set<SfOrg>();
  for (const category of ["nonScratchOrgs", "scratchOrgs", "sandboxes", "devHubs", "other"]) {
    const list = data?.result?.[category];
    if (!Array.isArray(list)) continue;
    for (const o of list) {
      const username = o.username || o.userName;
      if (!username || seen.has(username.toLowerCase())) continue;
      seen.add(username.toLowerCase());
      // Scratch orgs report `status` ("Active") rather than `connectedStatus`.
      const status: string | undefined = o.connectedStatus;
      const connected = !status || status === "Connected" || status === "Unknown";
      const entry: SfOrg = {
        alias: o.alias || undefined,
        username,
        orgId: o.orgId || "",
        instanceUrl: o.instanceUrl || "",
        isDefault: o.isDefaultUsername || o.isDefaultDevHub || false,
        kind: orgKind({
          instanceUrl: o.instanceUrl,
          isSandbox: o.isSandbox,
          isScratch: o.isScratch,
          trialExpirationDate: o.trailExpirationDate ?? o.trialExpirationDate,
          orgEdition: o.orgEdition,
        }),
        connected,
        status: connected ? undefined : firstLine(status),
      };
      if (o.orgEdition || (o.trailExpirationDate ?? o.trialExpirationDate) || typeof o.isSandbox === "boolean") described.add(entry);
      orgs.push(entry);
    }
  }
  // A login made without `sf org login web` (a token or JWT login, e.g. a test rep's) has no edition,
  // trial expiry or sandbox flag, so on its own it reads as production. Another connection to the same
  // org that has them knows better.
  for (const entry of orgs) {
    if (described.has(entry) || !entry.orgId) continue;
    const sibling = orgs.find((o) => o !== entry && described.has(o) && o.orgId === entry.orgId);
    if (sibling) entry.kind = sibling.kind;
  }
  return orgs;
}

function firstLine(text?: string): string | undefined {
  return text?.split("\n")[0].trim() || undefined;
}

const LIST_TTL_MS = 20_000;
/** A full listing checks every login, about 9 s with a dozen orgs; many orgs or slow ones take longer. */
const FULL_LIST_TIMEOUT_MS = 90_000;
const QUICK_LIST_TIMEOUT_MS = 15_000;
type OrgList = { orgs: SfOrg[]; error?: string };
/** The last listing that worked, and when. */
let cached: { at: number; list: OrgList } | undefined;
let running: Promise<OrgList> | undefined;

/**
 * The sf CLI's connections, cached briefly — resolving a session's org shouldn't spawn sf every
 * time. Once the cache is old, callers get it at once while sf runs again in the background
 * (`sf org list` takes seconds, and every session list, search and Library lookup asks);
 * `fresh` waits for a new listing. Before the first full listing there's no cache, so callers
 * get a quick one without connection status while the full one runs (`pendingOrgList`).
 */
export function listSfOrgs(options: { fresh?: boolean } = {}): Promise<OrgList> {
  return listOrgsRaw(options).then(withKinds);
}

function listOrgsRaw(options: { fresh?: boolean }): Promise<OrgList> {
  if (!options.fresh && cached && Date.now() - cached.at < LIST_TTL_MS) return Promise.resolve(cached.list);
  const listing = running ?? runOrgList();
  if (options.fresh) return listing;
  return cached ? Promise.resolve(cached.list) : quickOrgList();
}

/** The full listing in progress, if any — for telling the renderer when it lands. */
export function pendingOrgList(): Promise<OrgList> | undefined {
  return running?.then(withKinds);
}

/** One listing in flight at a time; only one that worked is kept. */
function spawnOrgList(args: string[], timeout: number): Promise<OrgList> {
  return new Promise<OrgList>((resolve) => {
    execSf(["org", "list", "--json", ...args], { timeout }, (error, stdout) => {
      if (error && !stdout) {
        resolve({ orgs: [], error: error.message });
        return;
      }
      try {
        resolve({ orgs: parseOrgList(stdout) });
      } catch {
        resolve({ orgs: [], error: "Failed to parse sf org list output" });
      }
    });
  });
}

function runOrgList(): Promise<OrgList> {
  const promise = spawnOrgList([], FULL_LIST_TIMEOUT_MS);
  running = promise;
  promise.then((list) => {
    if (running === promise) running = undefined;
    // A failed listing isn't kept, so the next call tries again.
    if (!list.error) cached = { at: Date.now(), list };
  });
  return promise;
}

let quick: Promise<OrgList> | undefined;

/**
 * The connections without checking each login, which is what makes `sf org list` slow (about 9 s
 * with a dozen orgs, under 1 s without): every connection reads as connected until the full
 * listing says otherwise. Run once, at startup.
 */
function quickOrgList(): Promise<OrgList> {
  if (!quick) {
    const promise = spawnOrgList(["--skip-connection-status"], QUICK_LIST_TIMEOUT_MS);
    quick = promise;
    promise.then((list) => {
      if (list.error && quick === promise) quick = undefined;
    });
  }
  return quick;
}

/**
 * The listing right after `username` logged in, without waiting on a full one: a quick listing
 * with each connection's status carried over from the last full one (new connections and the
 * one just logged in read as connected). It's cached, and a full listing starts behind it.
 */
export async function listAfterLogin(username: string): Promise<OrgList> {
  const list = await spawnOrgList(["--skip-connection-status"], QUICK_LIST_TIMEOUT_MS);
  if (list.error) return listSfOrgs({ fresh: true });
  const merged = { orgs: withKnownStatus(list.orgs, cached?.list.orgs ?? [], username) };
  cached = { at: Date.now(), list: merged };
  if (!running) runOrgList();
  return withKinds(merged);
}

/** `quick`'s connections with the statuses `known` has for them, `loggedIn` connected. */
export function withKnownStatus(quick: SfOrg[], known: SfOrg[], loggedIn: string): SfOrg[] {
  return quick.map((o) => {
    if (sameUsername(o.username, loggedIn)) return { ...o, connected: true, status: undefined };
    const before = known.find((k) => sameUsername(k.username, o.username));
    return before ? { ...o, connected: before.connected, status: before.status } : o;
  });
}

/** What `sf org login web --json` printed: the username it logged in as, or why it didn't. */
export function parseLoginResult(stdout: string): { username: string } | { error: string } {
  try {
    const data = JSON.parse(stdout);
    const username = data?.result?.username;
    if (data?.status === 0 && typeof username === "string" && username) return { username };
    return { error: firstLine(data?.message) ?? "The sf CLI didn't finish the login." };
  } catch {
    return { error: firstLine(stdout) ?? "The sf CLI didn't finish the login." };
  }
}

let loginChild: ChildProcess | undefined;

/**
 * Start `sf org login web` and report how it ended. Only one runs at a time: it listens on a
 * fixed local port for the browser's callback, so a login left waiting would make the next fail.
 */
export function startOrgLogin(args: string[], onDone: (result: { username: string } | { error: string }) => void): void {
  // All of it: a launcher stopped on its own leaves the login holding the port.
  if (loginChild) stopSf(loginChild);
  const child = spawnSf(["org", "login", "web", "--json", ...args], ["ignore", "pipe", "ignore"]);
  loginChild = child;
  let stdout = "";
  let settled = false;
  const finish = (result: { username: string } | { error: string }) => {
    if (settled) return;
    settled = true;
    if (loginChild === child) loginChild = undefined;
    // A login replaced by a newer one isn't reported; the newer one will be.
    if (wasStopped(child) && "error" in result) return;
    onDone(result);
  };
  child.stdout?.on("data", (chunk) => (stdout += chunk));
  child.on("error", (error) => finish({ error: error.message }));
  child.on("close", () => finish(parseLoginResult(stdout)));
}

/**
 * The connection `key` (an alias or username) names; with no key, the one the tools
 * fall back to — the sf CLI default, or the only connection there is.
 */
/** 15- and 18-character org Ids of the same org compare equal. */
export function sameOrgId(a: string | undefined, b: string | undefined): boolean {
  return !!a && !!b && a.slice(0, 15) === b.slice(0, 15);
}

export function pickOrg(orgs: SfOrg[], key?: string): SfOrg | undefined {
  if (key) return orgs.find((o) => matchesOrg(o, key));
  return orgs.find((o) => o.isDefault) ?? (orgs.length === 1 ? orgs[0] : undefined);
}

export async function resolveOrg(key?: string): Promise<SfOrg | undefined> {
  return pickOrg((await listSfOrgs()).orgs, key);
}

/**
 * Why `sf org login web` shouldn't start with these, or null. The login page is the user's to choose
 * (My Domain and custom login hosts included) but must be https, and an alias can't be read as a flag.
 */
export function loginArgsProblem(alias: unknown, instanceUrl: unknown): string | null {
  if (alias !== undefined && alias !== "" && (typeof alias !== "string" || !/^[^\s\p{Cc}-][^\s\p{Cc}]{0,254}$/u.test(alias))) {
    return "An alias can't contain spaces or start with a dash.";
  }
  if (instanceUrl === undefined || instanceUrl === "") return null;
  if (typeof instanceUrl !== "string") return "The login URL isn't a URL.";
  try {
    const u = new URL(instanceUrl);
    if (u.protocol !== "https:" || u.username || u.password) return "Use an https:// login URL.";
  } catch {
    return "The login URL isn't a URL.";
  }
  return null;
}
