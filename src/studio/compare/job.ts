/**
 * Org compare as a background job (like Test plans' runs): reads both orgs from
 * this server — the selected org and another sf CLI connection — and keeps only
 * what differs. Read-only against both. Poll with `compareStatus`.
 */

import { collectConfig } from "../../config/collect.js";
import type { ConfigSnapshot } from "../../config/types.js";
import type { FileProperties, RetrievedFiles } from "../../salesforce/direct-metadata.js";
import {
  listMetadataComponents,
  orgApiVersionDetails,
  retrievePackage,
  runSoqlQuery,
  runToolingQuery,
  type CliResult,
  type SoqlQueryResult,
} from "../../salesforce/cli.js";
import {
  emptySnapshot,
  keepAfterRead,
  lowerVersion,
  mergeReferences,
  selectMembers,
  type Member,
} from "./collect.js";
import { compareSides, type Comparable, type SectionDef, type SideRead } from "./diff.js";
import {
  CONFIG_SECTIONS,
  ORG_SECTIONS,
  configItems,
  configReferences,
  orgFactItems,
  sideInfo,
  type Row,
} from "./facts.js";
import {
  LABEL_CHILD,
  OBJECT_CHILDREN,
  RETRIEVE_CHUNK,
  RETRIEVE_CONCURRENCY,
  typesFor,
} from "./metadata-types.js";
import { listingKey, normalizeFiles, sectionId } from "./normalize.js";
import { dropMissingReferences, leftOutNote, sideKnowledge } from "./references.js";
import type {
  CompareJobStatus,
  CompareResult,
  CompareScope,
  CompareSideInfo,
  CompareStep,
} from "./types.js";

export interface CompareDeps {
  soql: (q: string, org: string) => Promise<CliResult<SoqlQueryResult>>;
  tooling: (q: string, org: string) => Promise<CliResult<SoqlQueryResult>>;
  config: (org: string) => Promise<ConfigSnapshot>;
  apiInfo: (org: string) => Promise<{ instanceUrl: string | null; version: string }>;
  list: (types: string[], org: string, apiVersion?: string) => Promise<CliResult<FileProperties[]>>;
  retrieve: (
    members: Member[],
    org: string,
    options: { apiVersion?: string }
  ) => Promise<CliResult<RetrievedFiles>>;
}

const defaultDeps: CompareDeps = {
  soql: (q, org) => runSoqlQuery(q, org),
  tooling: (q, org) => runToolingQuery(q, org),
  config: (org) => collectConfig(org, undefined, { strict: true }),
  apiInfo: (org) => orgApiVersionDetails(org),
  list: (types, org, v) => listMetadataComponents(types, org, v),
  retrieve: (members, org, options) =>
    retrievePackage(members, org, { ...options, timeoutMs: 900_000 }),
};

interface Job extends CompareJobStatus {
  cancelled: boolean;
}

const MAX_FINISHED_JOBS = 5;
const jobs = new Map<string, Job>();

class CancelledError extends Error {
  constructor() {
    super("Compare cancelled");
  }
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

function snapshot(job: Job): CompareJobStatus {
  const { cancelled: _c, steps, ...rest } = job;
  return { ...rest, steps: steps.map((s) => ({ ...s })) };
}

function pruneFinished() {
  const finished = [...jobs.values()].filter((j) => j.state !== "running");
  for (const job of finished.slice(0, Math.max(0, finished.length - MAX_FINISHED_JOBS)))
    jobs.delete(job.jobId);
}

function planSteps(scope: CompareScope): CompareStep[] {
  const per = (side: "a" | "b"): CompareStep[] => [
    { id: `${side}:facts`, side, label: "Org facts", state: "waiting" },
    { id: `${side}:config`, side, label: "LSC configuration", state: "waiting" },
    ...(scope === "config"
      ? []
      : [
          { id: `${side}:list`, side, label: "Metadata list", state: "waiting" as const },
          { id: `${side}:retrieve`, side, label: "Metadata retrieve", state: "waiting" as const },
        ]),
  ];
  return [
    ...per("a"),
    ...per("b"),
    { id: "both:compare", side: "both", label: "Comparing", state: "waiting" },
  ];
}

export function startCompare(
  org: string,
  otherOrg: string,
  scope: CompareScope,
  deps: CompareDeps = defaultDeps
): CompareJobStatus {
  if (!otherOrg || otherOrg.toLowerCase() === org.toLowerCase())
    throw new Error("Pick a different org to compare with.");
  if ([...jobs.values()].some((j) => j.state === "running" && j.org === org))
    throw new Error("A compare is already running for this org.");
  const job: Job = {
    jobId: `cmp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    org,
    otherOrg,
    scope,
    state: "running",
    startedAt: new Date().toISOString(),
    steps: planSteps(scope),
    cancelled: false,
  };
  jobs.set(job.jobId, job);

  runCompare(job, deps)
    .then((result) => {
      if (job.cancelled) job.state = "cancelled";
      else {
        job.state = "done";
        job.result = result;
      }
    })
    .catch((err) => {
      job.state = job.cancelled ? "cancelled" : "failed";
      if (!job.cancelled) job.error = message(err);
      for (const s of job.steps)
        if (s.state === "running") s.state = job.cancelled ? "waiting" : "failed";
    })
    .finally(() => {
      job.finishedAt = new Date().toISOString();
      pruneFinished();
    });
  return snapshot(job);
}

export function compareStatus(jobId: string): CompareJobStatus {
  const job = jobs.get(jobId);
  if (!job) throw new Error("This compare is no longer available (the engine may have restarted).");
  return snapshot(job);
}

export function activeCompare(org: string): CompareJobStatus | null {
  const job = [...jobs.values()].find((j) => j.state === "running" && j.org === org);
  return job ? snapshot(job) : null;
}

export function cancelCompare(jobId: string): CompareJobStatus {
  const job = jobs.get(jobId);
  if (!job) throw new Error("This compare is no longer available.");
  if (job.state === "running") job.cancelled = true;
  return snapshot(job);
}

/** Run `fn` as step `id`: running → done, or failed with the error kept on the step. */
async function step<T>(
  job: Job,
  id: string,
  fn: (set: (detail: string) => void) => Promise<T>
): Promise<T> {
  if (job.cancelled) throw new CancelledError();
  const s = job.steps.find((x) => x.id === id)!;
  s.state = "running";
  try {
    const out = await fn((detail) => (s.detail = detail));
    if (job.cancelled) throw new CancelledError();
    s.state = "done";
    return out;
  } catch (err) {
    if (err instanceof CancelledError) throw err;
    s.state = "failed";
    s.detail = message(err);
    throw err;
  }
}

/** A failed read becomes a section error on that side, never a missing section. */
async function soft<T>(
  fn: () => Promise<T>
): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    if (err instanceof CancelledError) throw err;
    return { ok: false, error: message(err) };
  }
}

const rows = (r: CliResult<SoqlQueryResult>): Row[] => {
  if (!r.success) throw new Error(r.error ?? "Query failed");
  return (r.data?.records ?? []) as Row[];
};

interface SideBase {
  side: "a" | "b";
  org: string;
  info: CompareSideInfo;
  read: SideRead;
  config: ConfigSnapshot;
  version?: string;
}

async function readBase(
  job: Job,
  side: "a" | "b",
  org: string,
  deps: CompareDeps
): Promise<SideBase> {
  const read: SideRead = { items: [], errors: {} };
  let info: CompareSideInfo = { org, label: org };
  let version: string | undefined;

  await step(job, `${side}:facts`, async () => {
    const [orgRow, api, packages, psls, models] = await Promise.all([
      soft(
        async () =>
          rows(
            await deps.soql(
              "SELECT Id, Name, OrganizationType, IsSandbox, InstanceName, TrialExpirationDate, DefaultLocaleSidKey, LanguageLocaleKey, TimeZoneSidKey FROM Organization LIMIT 1",
              org
            )
          )[0]
      ),
      soft(() => deps.apiInfo(org)),
      soft(async () =>
        rows(
          await deps.tooling(
            "SELECT SubscriberPackage.Name, SubscriberPackage.NamespacePrefix, SubscriberPackageVersion.MajorVersion, SubscriberPackageVersion.MinorVersion, SubscriberPackageVersion.PatchVersion, SubscriberPackageVersion.BuildNumber FROM InstalledSubscriberPackage",
            org
          )
        )
      ),
      soft(async () =>
        rows(
          await deps.soql(
            "SELECT DeveloperName, MasterLabel, TotalLicenses, Status FROM PermissionSetLicense",
            org
          )
        )
      ),
      soft(async () =>
        rows(await deps.soql("SELECT DeveloperName, Name, State FROM Territory2Model", org))
      ),
    ]);
    if (!orgRow.ok) throw new Error(`Couldn't read ${org}: ${orgRow.error}`);
    version = api.ok ? api.value.version : undefined;
    info = sideInfo(
      org,
      orgRow.value,
      api.ok ? (api.value.instanceUrl ?? undefined) : undefined,
      version
    );
    if (!packages.ok) read.errors["org:packages"] = packages.error;
    if (!psls.ok) read.errors["org:psl"] = psls.error;
    // An org without Enterprise Territory Management has no Territory2Model: that's an answer, not an error.
    read.items.push(
      ...orgFactItems({
        org: orgRow.value,
        apiVersion: version,
        packages: packages.ok ? packages.value : undefined,
        psls: psls.ok ? psls.value : undefined,
        territoryModels: models.ok ? models.value : [],
      })
    );
  });

  let config = emptySnapshot(org);
  await step(job, `${side}:config`, async (detail) => {
    const got = await soft(() => deps.config(org));
    if (got.ok) {
      config = got.value;
      const items = configItems(config);
      read.items.push(...items);
      detail(`${items.length} records`);
    } else {
      for (const s of CONFIG_SECTIONS) read.errors[s.id] = got.error;
      detail("Couldn't read the Admin Console");
    }
  });
  return { side, org, info, read, config, version };
}

async function readMetadata(
  job: Job,
  base: SideBase,
  listing: FileProperties[],
  members: { core: Member[]; rest: Member[] },
  version: string | undefined,
  deps: CompareDeps
): Promise<void> {
  const { side, org, read } = base;
  if (!listing.length && Object.keys(read.errors).some((k) => k.startsWith("md:"))) {
    const s = job.steps.find((x) => x.id === `${side}:retrieve`);
    if (s) {
      s.state = "failed";
      s.detail = "Skipped: the metadata list couldn't be read";
    }
    return;
  }
  await step(job, `${side}:retrieve`, async (detail) => {
    const chunks: Member[][] = [];
    if (members.core.length) chunks.push(members.core);
    for (let i = 0; i < members.rest.length; i += RETRIEVE_CHUNK)
      chunks.push(members.rest.slice(i, i + RETRIEVE_CHUNK));
    const files: RetrievedFiles = new Map();
    let failed: string | undefined;
    let done = 0;
    const show = () =>
      detail(
        chunks.length > 1
          ? `${done} of ${chunks.length} parts`
          : `${chunks[0]?.length ?? 0} components`
      );
    show();
    let next = 0;
    const worker = async () => {
      while (next < chunks.length) {
        const chunk = chunks[next++];
        if (job.cancelled) throw new CancelledError();
        const r = await deps.retrieve(chunk, org, { apiVersion: version });
        if (!r.success || !r.data) {
          failed = r.error ?? "Retrieve failed";
          for (const t of new Set(chunk.map((m) => m.type))) markTypeError(read, t, failed);
        } else for (const [k, v] of r.data) files.set(k, v);
        done++;
        show();
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(RETRIEVE_CONCURRENCY, chunks.length) }, worker)
    );
    const byKey = new Map(listing.map((p) => [listingKey(p.type, p.fullName), p]));
    read.items.push(...normalizeFiles({ files, listing: byKey }));
    detail(failed ? "Some components couldn't be read" : `${files.size} files`);
  });
}

function markTypeError(read: SideRead, type: string, error: string) {
  read.errors[sectionId(type)] = error;
  if (type === "CustomObject")
    for (const c of OBJECT_CHILDREN) read.errors[sectionId(c.type)] = error;
  if (type === "CustomLabels") read.errors[sectionId(LABEL_CHILD.type)] = error;
}

export function sectionDefs(scope: CompareScope): SectionDef[] {
  const md: SectionDef[] = [];
  for (const t of typesFor(scope)) {
    if (t.type === "CustomLabels") {
      md.push({ id: sectionId(LABEL_CHILD.type), title: LABEL_CHILD.title, group: "metadata" });
      continue;
    }
    md.push({ id: sectionId(t.type), title: t.title, group: "metadata" });
    if (t.type === "CustomObject")
      for (const c of OBJECT_CHILDREN)
        md.push({ id: sectionId(c.type), title: c.title, group: "metadata" });
  }
  const profiles = md.find((d) => d.id === sectionId("Profile"));
  if (profiles)
    profiles.note =
      "Profiles are compared for the objects, layouts, tabs and apps read here, not every permission they hold.";
  return [...ORG_SECTIONS, ...CONFIG_SECTIONS, ...md];
}

async function runCompare(job: Job, deps: CompareDeps): Promise<CompareResult> {
  const { scope } = job;
  const [a, b] = await Promise.all([
    readBase(job, "a", job.org, deps),
    readBase(job, "b", job.otherOrg, deps),
  ]);
  const notes: string[] = [];
  const leftOut = new Map<string, number>();
  let listA: FileProperties[] = [];
  let listB: FileProperties[] = [];

  if (scope !== "config") {
    const version = lowerVersion(a.version, b.version);
    if (a.version && b.version && a.version !== b.version)
      notes.push(
        `The orgs are on different API versions (${a.version} and ${b.version}); both were read at ${version}.`
      );
    const types = typesFor(scope).map((t) => t.type);
    const list = async (side: SideBase): Promise<FileProperties[]> => {
      try {
        return await step(job, `${side.side}:list`, async (detail) => {
          const r = await deps.list(types, side.org, version);
          if (!r.success) throw new Error(r.error ?? "Couldn't list metadata");
          detail(`${r.data?.length ?? 0} components`);
          return r.data ?? [];
        });
      } catch (err) {
        if (err instanceof CancelledError) throw err;
        // Nothing read from this side's metadata can be called missing or the same.
        for (const t of types) markTypeError(side.read, t, message(err));
        return [];
      }
    };
    [listA, listB] = await Promise.all([list(a), list(b)]);
    const refs = mergeReferences(configReferences(a.config), configReferences(b.config));
    const members = selectMembers(scope, [listA, listB], refs);
    if (members.cut)
      notes.push(
        `Broad scope reads at most 10,000 components a side; ${members.cut.toLocaleString("en-US")} were left out.`
      );
    await Promise.all([
      readMetadata(job, a, listA, members, version, deps),
      readMetadata(job, b, listB, members, version, deps),
    ]);
    // Pages, triggers and flows: kept when either side's copy is on an LSC object.
    const objectsOf = new Map<string, (string | null | undefined)[]>();
    for (const i of [...a.read.items, ...b.read.items])
      if (i.group === "metadata") objectsOf.set(i.key, [...(objectsOf.get(i.key) ?? []), i.object]);
    const keep = (i: Comparable) =>
      i.group !== "metadata" || keepAfterRead(scope, i.type, objectsOf.get(i.key) ?? [], refs);
    a.read.items = a.read.items.filter(keep);
    b.read.items = b.read.items.filter(keep);
  }

  const defs = sectionDefs(scope);
  if (scope !== "config") {
    const known = (side: SideBase, listing: FileProperties[]) =>
      sideKnowledge(
        listing,
        typesFor(scope)
          .map((t) => t.type)
          .filter((t) => !side.read.errors[sectionId(t)]),
        side.read.items
          .filter(
            (i) => i.type === "CustomObject" || i.type === "CustomField" || i.type === "RecordType"
          )
          .map((i) => i.key)
      );
    const dropped = dropMissingReferences(
      a.read.items,
      b.read.items,
      known(a, listA),
      known(b, listB)
    );
    a.read.items = dropped.a;
    b.read.items = dropped.b;
    for (const [type, count] of Object.entries(dropped.left)) {
      const def = defs.find((d) => d.id === sectionId(type));
      if (def) def.note = [def.note, leftOutNote(count)].filter(Boolean).join(" ");
      leftOut.set(sectionId(type), count);
    }
  }

  return step(job, "both:compare", async () => {
    const { sections, items, counts } = compareSides(defs, a.read, b.read);
    // A section whose every difference was left out isn't drawn, so its note goes with the result's.
    for (const s of sections) {
      const n = leftOut.get(s.id);
      if (n && !s.counts.onlyA && !s.counts.onlyB && !s.counts.differs)
        notes.push(`${s.title}: ${leftOutNote(n)}`);
    }
    return {
      a: a.info,
      b: b.info,
      scope,
      generatedAt: new Date().toISOString(),
      sections,
      items,
      counts,
      notes,
    };
  });
}
