import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronRight,
  Copy,
  Download,
  GitCompareArrows,
  Search,
  Sparkles,
  Square,
} from "lucide-react";
import type {
  CompareItem,
  CompareJobStatus,
  CompareResult,
  CompareScope,
  CompareStep,
} from "./compare-types";
import {
  DEFAULT_FILTER,
  SCOPE_DETAIL,
  SCOPE_LABEL,
  activeText,
  askPrompt,
  differences,
  entriesFor,
  exportName,
  filterItems,
  groupBySection,
  groupSummary,
  groupTitle,
  rowSummary,
  comparedAgo,
  SECTION_PREVIEW,
  sectionErrors,
  stampText,
  statusCounts,
  statusLabel,
  statusTone,
  stepTone,
  stepsFor,
  summaryText,
  toMarkdown,
  type CompareFilter,
  type ObjectGroup,
  type SectionEntry,
  type StatusFilter,
} from "./compare-logic";
import { useOrgs } from "../../hooks/useOrgs";
import { matchesOrg, orgKey } from "../../orgs";
import Segmented from "../ui/Segmented";
import Spinner from "../ui/Spinner";
import StatusIcon from "../ui/StatusIcon";
import StateView from "../ui/StateView";
import { Limited } from "../ui/Limited";
import CompareCopyDialog from "./CompareCopy";
import {
  METADATA_HINT,
  copyKeys,
  isCopyable,
  isMetadataRow,
  selectionText,
} from "./compare-copy-logic";
import "./readiness.css";
import "./compare.css";

export interface CompareViewProps {
  onAskClaude: (prompt: string) => void;
  /** After Copy to B: B (a username) is about to be selected; open its tray for review. */
  onReviewOrg?: (username: string) => void;
}

/** Copy A → B: what the page hands the result and its rows. */
interface CopyControls {
  /** False when B isn't a connection that can be queued into (logged out). */
  enabled: boolean;
  picked: Set<string>;
  pick: (key: string) => void;
  clear: () => void;
  start: (keys: string[]) => void;
}

type Called<T> = { ok: true; data: T } | { ok: false; error: string };

async function call<T>(
  res: ReturnType<typeof window.lscApi.studioCompareActive>
): Promise<Called<T>> {
  try {
    const r = await res;
    const error = r.error || (r.data as { error?: string } | undefined)?.error;
    return error ? { ok: false, error } : { ok: true, data: r.data as T };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** The last compare per org, kept while the app runs so leaving the page doesn't lose it. */
const lastJob = new Map<string, CompareJobStatus>();
/** Job ids already saved to disk (or loaded from it), so a result is written once. */
const saved_ = new Set<string>();
const POLL_MS = 1500;
const otherKey = (org: string) => `roz.compare.other.${org.toLowerCase()}`;
const SCOPES: CompareScope[] = ["config", "lsc", "broad"];

/** Compare orgs: what differs between the selected org and another connection. Read-only against both. */
export default function CompareView({ onAskClaude, onReviewOrg }: CompareViewProps) {
  const { orgs, current, select } = useOrgs();
  const self = current ? current.username.toLowerCase() : "";
  const others = useMemo(
    () =>
      orgs
        .filter((o) => o.username.toLowerCase() !== self && o.connected)
        // LSC admin connections first, so the default org B is one worth comparing; "No LSC" last.
        .map((o, i) => ({ o, i, rank: o.role === "admin" ? 0 : o.role === "other" ? 2 : 1 }))
        .sort((x, y) => x.rank - y.rank || x.i - y.i)
        .map((x) => x.o),
    [orgs, self]
  );

  const [other, setOther] = useState("");
  const [scope, setScope] = useState<CompareScope>("lsc");
  const [job, setJob] = useState<CompareJobStatus | null>(() =>
    self ? (lastJob.get(self) ?? null) : null
  );
  const [startError, setStartError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [filter, setFilter] = useState<CompareFilter>(DEFAULT_FILTER);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [exportNote, setExportNote] = useState<string | null>(null);
  // Copy to B: the rows picked, and the rows in the open confirm.
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [copying, setCopying] = useState<string[] | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Org switch: that org's last compare, its remembered org B, and any compare still running for it.
  useEffect(() => {
    setJob(self ? (lastJob.get(self) ?? null) : null);
    setFilter(DEFAULT_FILTER);
    setOpen(new Set());
    setPicked(new Set());
    setCopying(null);
    setStartError(null);
    setPollError(null);
    setOther(self ? (localStorage.getItem(otherKey(self)) ?? "") : "");
    if (!self) return;
    let gone = false;
    let running = false;
    void call<{ job: CompareJobStatus | null }>(window.lscApi.studioCompareActive()).then((r) => {
      if (!gone && r.ok && r.data?.job) {
        running = true;
        setJob(r.data.job);
      }
    });
    // The last compare from an earlier app run, unless one is on screen or running already.
    if (!lastJob.has(self))
      void window.lscApi
        .compareResultGet(self)
        .then((saved) => {
          const job = saved as CompareJobStatus | null;
          if (gone || running || job?.state !== "done" || !Array.isArray(job.result?.items)) return;
          saved_.add(job.jobId);
          setJob((j) => j ?? job);
        })
        .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [self]);

  // Pick a valid org B once the list is known.
  useEffect(() => {
    if (!others.length) return;
    if (!others.some((o) => orgKey(o) === other)) setOther(orgKey(others[0]));
  }, [others, other]);

  useEffect(() => {
    if (job && self) lastJob.set(self, job);
    // A compare that just finished is kept on disk, so it's here the next time the app opens.
    if (job?.state === "done" && job.result && self && !saved_.has(job.jobId)) {
      saved_.add(job.jobId);
      void window.lscApi.compareResultSave(self, job).catch(() => undefined);
    }
  }, [job, self]);

  const running = job?.state === "running";
  const jobId = job?.jobId;
  useEffect(() => {
    if (!running || !jobId) return;
    let gone = false;
    const tick = async () => {
      const r = await call<CompareJobStatus>(window.lscApi.studioCompareStatus(jobId));
      if (gone) return;
      if (r.ok) {
        setPollError(null);
        setJob(r.data);
        if (r.data.state !== "running") return;
      } else setPollError(r.error);
      timer.current = setTimeout(tick, POLL_MS);
    };
    timer.current = setTimeout(tick, POLL_MS);
    return () => {
      gone = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [running, jobId]);

  const start = useCallback(async () => {
    if (!other) return;
    setStarting(true);
    setStartError(null);
    localStorage.setItem(otherKey(self), other);
    const r = await call<CompareJobStatus>(window.lscApi.studioCompareStart(other, scope));
    setStarting(false);
    if (!r.ok) {
      setStartError(r.error);
      return;
    }
    setFilter(DEFAULT_FILTER);
    setOpen(new Set());
    setJob(r.data);
  }, [other, scope, self]);

  const cancel = useCallback(async () => {
    if (!jobId) return;
    const r = await call<CompareJobStatus>(window.lscApi.studioCompareCancel(jobId));
    if (r.ok) setJob(r.data);
  }, [jobId]);

  const result = job?.state === "done" ? job.result : undefined;
  const items = useMemo(() => (result ? filterItems(result.items, filter) : []), [result, filter]);
  // A new result starts with nothing picked.
  useEffect(() => setPicked(new Set()), [result?.generatedAt]);
  // Copy goes to B's tray, which is keyed by B's username, so B must be a known connection.
  const bOrg = result ? orgs.find((o) => matchesOrg(o, result.b.org)) : undefined;
  const pick = (key: string) =>
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const reviewInB = async () => {
    if (!bOrg) return;
    setCopying(null);
    onReviewOrg?.(bOrg.username);
    await select(orgKey(bOrg));
  };

  const exportReport = useCallback(async () => {
    if (!result) return;
    setExportNote(null);
    try {
      const res = await window.lscApi.perfSaveFile(
        exportName(result),
        toMarkdown(result, items),
        "md"
      );
      if (!res.canceled) setExportNote("Report saved.");
    } catch (err) {
      setExportNote(
        `Couldn't save the report: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }, [result, items]);

  const toggle = (key: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  if (!current)
    return (
      <div className="cmp-fill">
        <StateView
          kind="empty"
          icon={GitCompareArrows}
          title="Pick an org first"
          detail="Choose the org to compare from in the sidebar."
        />
      </div>
    );

  const aLabel = orgKey(current);
  return (
    <div className="cmp-wrap">
      <div className="cmp">
        <aside className="cmp-side">
          <h3 className="ui-section-title">Compare</h3>
          <div className="cmp-orgs">
            <div className="cmp-org">
              <span className="cmp-org-tag">A</span>
              <span className="cmp-org-name" title={current.username}>
                {aLabel}
              </span>
            </div>
            <label className="cmp-org">
              <span className="cmp-org-tag">B</span>
              {others.length ? (
                <select
                  className="studio-select"
                  value={other}
                  onChange={(e) => setOther(e.target.value)}
                  disabled={running}
                  aria-label="Org to compare with"
                >
                  {others.map((o) => (
                    <option key={o.username} value={orgKey(o)}>
                      {orgKey(o)}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="cmp-muted">No other org is logged in</span>
              )}
            </label>
          </div>
          <Segmented
            aria-label="What to compare"
            size="sm"
            options={SCOPES.map((s) => ({ value: s, label: SCOPE_LABEL[s], disabled: running }))}
            value={scope}
            onChange={setScope}
          />
          <p className="cmp-muted">{SCOPE_DETAIL[scope]}</p>
          <div className="cmp-actions">
            {running ? (
              <button className="studio-btn" onClick={cancel}>
                <Square size={14} strokeWidth={1.75} aria-hidden="true" /> Stop
              </button>
            ) : (
              <button className="studio-btn primary" onClick={start} disabled={!other || starting}>
                {starting ? (
                  <Spinner size={14} />
                ) : (
                  <GitCompareArrows size={14} strokeWidth={1.75} aria-hidden="true" />
                )}
                Compare
              </button>
            )}
          </div>
          {startError && <div className="cmp-error">{startError}</div>}
          {!others.length && (
            <p className="cmp-muted">
              Log in to another org from the org menu at the top of the sidebar to compare with it.
            </p>
          )}
          {job && <Steps job={job} />}
          {result && <SectionList result={result} filter={filter} setFilter={setFilter} />}
        </aside>

        <main className="cmp-main">
          {!job && (
            <StateView
              kind="empty"
              icon={GitCompareArrows}
              title="Compare two orgs"
              detail="When something works in one org and not another, compare them to see what's set up differently. Nothing is changed in either org."
            />
          )}
          {running && (
            <StateView
              kind="loading"
              title={`Comparing ${job.org} with ${job.otherOrg}`}
              detail="Reading both orgs. Progress is on the left; you can leave this page and come back."
            />
          )}
          {pollError && running && (
            <div className="cmp-error cmp-poll-error">Couldn't check progress: {pollError}</div>
          )}
          {job?.state === "failed" && (
            <StateView
              kind="error"
              title="The compare didn't finish"
              detail={job.error ?? "Something went wrong."}
              actions={
                <button className="studio-btn" onClick={start}>
                  Try again
                </button>
              }
            />
          )}
          {job?.state === "cancelled" && (
            <StateView
              kind="empty"
              icon={GitCompareArrows}
              title="Compare stopped"
              actions={
                <button className="studio-btn" onClick={start}>
                  Compare again
                </button>
              }
            />
          )}
          {result && (
            <ResultPage
              result={result}
              items={items}
              filter={filter}
              setFilter={setFilter}
              open={open}
              toggle={toggle}
              onAsk={(item) => onAskClaude(askPrompt(item, result))}
              copy={{
                enabled: !!bOrg,
                picked,
                pick,
                clear: () => setPicked(new Set()),
                start: setCopying,
              }}
              onExport={exportReport}
              exportNote={exportNote}
            />
          )}
        </main>
      </div>
      {result && bOrg && copying && (
        <CompareCopyDialog
          result={result}
          keys={copying}
          bUsername={bOrg.username.toLowerCase()}
          production={bOrg.kind === "production"}
          onClose={() => setCopying(null)}
          onReviewInB={reviewInB}
        />
      )}
    </div>
  );
}

function Steps({ job }: { job: CompareJobStatus }) {
  const sides: { side: CompareStep["side"]; title: string }[] = [
    { side: "a", title: job.org },
    { side: "b", title: job.otherOrg },
    { side: "both", title: "" },
  ];
  return (
    <div className="cmp-steps">
      {sides.map(({ side, title }) => (
        <div key={side} className="cmp-step-group">
          {title && <div className="cmp-step-title">{title}</div>}
          <ul>
            {stepsFor(job.steps, side).map((s) => {
              const tone = stepTone(s);
              return (
                <li key={s.id} className={`cmp-step ${s.state}`}>
                  {tone === "running" ? (
                    <Spinner size={14} />
                  ) : (
                    <StatusIcon tone={tone} size={16} />
                  )}
                  <span className="cmp-step-label">{s.label}</span>
                  {s.detail && (
                    <span className="cmp-step-detail" title={s.detail}>
                      {s.detail}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

function SectionList({
  result,
  filter,
  setFilter,
}: {
  result: CompareResult;
  filter: CompareFilter;
  setFilter: React.Dispatch<React.SetStateAction<CompareFilter>>;
}) {
  const groups: { id: CompareResult["sections"][number]["group"]; title: string }[] = [
    { id: "org", title: "Org" },
    { id: "config", title: "LSC configuration" },
    { id: "metadata", title: "Metadata" },
  ];
  return (
    <nav className="cmp-sections" aria-label="Sections">
      <button
        className={`cmp-section${filter.section === null ? " selected" : ""}`}
        onClick={() => setFilter((f) => ({ ...f, section: null }))}
      >
        <span className="cmp-section-name">Everything</span>
        <span className="cmp-section-count">
          {differences(result.counts).toLocaleString("en-US")}
        </span>
      </button>
      {groups.map((g) => {
        const sections = result.sections.filter((s) => s.group === g.id);
        if (!sections.length) return null;
        return (
          <div key={g.id} className="cmp-section-group">
            <div className="cmp-step-title">{g.title}</div>
            {sections.map((s) => {
              const n = differences(s.counts);
              return (
                <button
                  key={s.id}
                  className={`cmp-section${filter.section === s.id ? " selected" : ""}${n || s.error ? "" : " quiet"}`}
                  onClick={() =>
                    setFilter((f) => ({ ...f, section: f.section === s.id ? null : s.id }))
                  }
                  title={
                    s.error
                      ? `${s.title}: ${s.error}`
                      : `${s.title}: ${s.total.toLocaleString("en-US")} compared`
                  }
                >
                  <span className="cmp-section-name">{s.title}</span>
                  {s.error ? (
                    <StatusIcon tone="warning" size={16} />
                  ) : (
                    <span className="cmp-section-count">
                      {n ? n.toLocaleString("en-US") : "Same"}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        );
      })}
    </nav>
  );
}

function ResultPage({
  result,
  items,
  filter,
  setFilter,
  open,
  toggle,
  onAsk,
  copy,
  onExport,
  exportNote,
}: {
  result: CompareResult;
  items: CompareItem[];
  filter: CompareFilter;
  setFilter: React.Dispatch<React.SetStateAction<CompareFilter>>;
  open: Set<string>;
  toggle: (key: string) => void;
  onAsk: (item: CompareItem) => void;
  copy: CopyControls;
  onExport: () => void;
  exportNote: string | null;
}) {
  const { a, b } = result;
  const counts = statusCounts(result.items, filter);
  const groups = groupBySection(result, items);
  const errors = sectionErrors(result);
  const hiddenIds = filter.hideIdsOnly ? result.items.filter((i) => i.idsOnly).length : 0;
  // In Everything, a long section shows its first rows; "Show all" opens it on its own.
  const folded = (list: unknown[]) => filter.section === null && list.length > SECTION_PREVIEW + 2;
  // A search shows the groups holding a match open.
  const searching = filter.search.trim() !== "";
  const top = useRef<HTMLDivElement>(null);
  const showSection = (id: string) => {
    setFilter((f) => ({ ...f, section: id }));
    top.current?.scrollIntoView({ block: "start" });
  };
  const statusOptions: { value: StatusFilter; label: string; count: number }[] = [
    { value: "all", label: "All", count: counts.all },
    { value: "differs", label: "Different", count: counts.differs },
    { value: "onlyA", label: `Only in A`, count: counts.onlyA },
    { value: "onlyB", label: `Only in B`, count: counts.onlyB },
  ];

  return (
    <div className="cmp-page ui-enter" ref={top}>
      <header className="cmp-head">
        <div className="cmp-head-text">
          <h2>
            <span className="cmp-head-org" title={a.org}>
              {a.label}
            </span>
            <span className="cmp-head-vs">and</span>
            <span className="cmp-head-org" title={b.org}>
              {b.label}
            </span>
          </h2>
          <p>{summaryText(result)}</p>
          <p className="cmp-muted" title={new Date(result.generatedAt).toLocaleString()}>
            {comparedAgo(result.generatedAt)} · {SCOPE_LABEL[result.scope]}
          </p>
        </div>
        <button className="studio-btn" onClick={onExport}>
          <Download size={14} strokeWidth={1.75} aria-hidden="true" /> Export…
        </button>
      </header>
      {exportNote && <div className="cmp-muted">{exportNote}</div>}

      <dl className="cmp-sides">
        {[
          { tag: "A", s: a },
          { tag: "B", s: b },
        ].map(({ tag, s }) => (
          <div key={tag} className="cmp-side-card">
            <dt>
              <span className="cmp-org-tag">{tag}</span> {s.org}
            </dt>
            <dd>
              {[
                s.name,
                s.isSandbox ? "Sandbox" : s.orgType,
                s.apiVersion ? `API ${s.apiVersion}` : "",
                s.instanceUrl?.replace(/^https:\/\//, ""),
              ]
                .filter(Boolean)
                .join(" · ")}
            </dd>
          </div>
        ))}
      </dl>

      {(result.notes.length > 0 || errors.length > 0) && (
        <ul className="cmp-notes">
          {result.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
          {errors.map((s) => (
            <li key={s.id} className="warning">
              <StatusIcon tone="warning" size={16} />
              <span>
                <strong>{s.title}</strong> wasn't fully compared. {s.error}
              </span>
            </li>
          ))}
        </ul>
      )}

      <div className="cmp-filters">
        <Segmented
          aria-label="Show"
          size="sm"
          options={statusOptions}
          value={filter.status}
          onChange={(status) => setFilter((f) => ({ ...f, status }))}
        />
        <label className="cmp-search">
          <Search size={14} strokeWidth={1.75} aria-hidden="true" />
          <input
            className="studio-input"
            type="search"
            placeholder="Search"
            aria-label="Search differences"
            value={filter.search}
            onChange={(e) => setFilter((f) => ({ ...f, search: e.target.value }))}
          />
        </label>
        <div className="cmp-checks">
          <label>
            <input
              type="checkbox"
              checked={filter.ipad}
              onChange={(e) => setFilter((f) => ({ ...f, ipad: e.target.checked }))}
            />
            Reaches iPads
          </label>
          <label title="Items whose only differences are record Ids, which differ between orgs for the same records">
            <input
              type="checkbox"
              checked={filter.hideIdsOnly}
              onChange={(e) => setFilter((f) => ({ ...f, hideIdsOnly: e.target.checked }))}
            />
            Hide Id-only differences{hiddenIds ? ` (${hiddenIds.toLocaleString("en-US")})` : ""}
          </label>
          <label>
            <input
              type="checkbox"
              checked={filter.hideManaged}
              onChange={(e) => setFilter((f) => ({ ...f, hideManaged: e.target.checked }))}
            />
            Hide managed package items
          </label>
        </div>
      </div>

      {!differences(result.counts) ? (
        <StateView
          kind="empty"
          layout="inline"
          icon={GitCompareArrows}
          title="No differences"
          detail={
            errors.length
              ? "Some sections couldn't be read, so they weren't compared."
              : "Everything compared is the same in both orgs."
          }
        />
      ) : !groups.length ? (
        <StateView
          kind="empty"
          layout="inline"
          icon={Search}
          title="Nothing matches"
          actions={
            <button className="studio-btn" onClick={() => setFilter(DEFAULT_FILTER)}>
              Clear filters
            </button>
          }
        />
      ) : (
        groups.map((g) => (
          <section key={g.section.id} className="cmp-group">
            <div className="studio-section-head">
              <h3 className="ui-section-title">
                {g.section.title}{" "}
                <span className="count">{g.items.length.toLocaleString("en-US")}</span>
              </h3>
              {filter.section && (
                <button
                  type="button"
                  className="studio-link-btn"
                  onClick={() => setFilter((f) => ({ ...f, section: null }))}
                >
                  All sections
                </button>
              )}
            </div>
            {g.section.note && <p className="cmp-muted">{g.section.note}</p>}
            {(() => {
              const entries = entriesFor(g.section, g.items);
              const shown = folded(entries) ? entries.slice(0, SECTION_PREVIEW) : entries;
              const renderItem = (item: CompareItem) => (
                <ItemRow
                  key={item.key}
                  item={item}
                  a={a.label}
                  b={b.label}
                  open={open.has(item.key)}
                  onToggle={() => toggle(item.key)}
                  onAsk={() => onAsk(item)}
                  copy={copy}
                />
              );
              return (
                <ul className="cmp-rows">
                  <Limited
                    as="li"
                    items={shown}
                    render={(entry: SectionEntry) =>
                      entry.kind === "item" ? (
                        renderItem(entry.item)
                      ) : (
                        <ObjectRow
                          key={entry.key}
                          group={entry}
                          a={a.label}
                          b={b.label}
                          open={searching || open.has(entry.key)}
                          onToggle={() => toggle(entry.key)}
                          renderItem={renderItem}
                        />
                      )
                    }
                  />
                  {folded(entries) && (
                    <li className="ui-show-more">
                      <button
                        type="button"
                        className="studio-link-btn"
                        onClick={() => showSection(g.section.id)}
                      >
                        Show all {g.items.length.toLocaleString("en-US")} in {g.section.title}
                      </button>
                    </li>
                  )}
                </ul>
              );
            })()}
          </section>
        ))
      )}
      {copy.enabled && copy.picked.size > 0 && (
        <div className="cmp-selbar" role="region" aria-label={`Copy to ${result.b.label}`}>
          <span className="cmp-selbar-text">{selectionText(copy.picked.size)}</span>
          <button className="studio-btn sm ghost" onClick={copy.clear}>
            Clear
          </button>
          <button
            className="studio-btn sm primary"
            onClick={() => copy.start(copyKeys(result.items, copy.picked))}
          >
            <Copy size={14} strokeWidth={1.75} aria-hidden="true" /> Copy to {result.b.label}…
          </button>
        </div>
      )}
    </div>
  );
}

function ObjectRow({
  group,
  a,
  b,
  open,
  onToggle,
  renderItem,
}: {
  group: ObjectGroup;
  a: string;
  b: string;
  open: boolean;
  onToggle: () => void;
  renderItem: (item: CompareItem) => React.ReactNode;
}) {
  const summary = groupSummary(group.counts, a, b);
  return (
    <li className={`cmp-item cmp-object${open ? " open" : ""}`}>
      <button className="cmp-row" onClick={onToggle} aria-expanded={open}>
        <ChevronRight size={14} strokeWidth={1.75} className="cmp-chevron" aria-hidden="true" />
        <span className="cmp-row-name" title={groupTitle(group)}>
          {group.object}
          <span className="cmp-row-label">
            {" "}
            · {group.items.length.toLocaleString("en-US")} differences
          </span>
        </span>
        <span className="cmp-row-summary" title={summary}>
          {summary}
        </span>
      </button>
      {open && <ul className="cmp-rows cmp-object-rows">{group.items.map(renderItem)}</ul>}
    </li>
  );
}

function ItemRow({
  item,
  a,
  b,
  open,
  onToggle,
  onAsk,
  copy,
}: {
  item: CompareItem;
  a: string;
  b: string;
  open: boolean;
  onToggle: () => void;
  onAsk: () => void;
  copy: CopyControls;
}) {
  const tone = statusTone(item.status);
  const pickable = copy.enabled && isCopyable(item);
  const isPicked = copy.picked.has(item.key);
  const active = activeText(item.active, a, b);
  const summary = open ? "" : rowSummary(item);
  const stamps = [
    { tag: "A", text: stampText(item.a) },
    { tag: "B", text: stampText(item.b) },
  ].filter((s) => s.text);
  return (
    <li
      className={`cmp-item${open ? " open" : ""}${pickable ? " pickable" : ""}${isPicked ? " picked" : ""}`}
    >
      {pickable && (
        <input
          type="checkbox"
          className="cmp-pick"
          checked={isPicked}
          onChange={() => copy.pick(item.key)}
          aria-label={`Select ${item.name} to copy to ${b}`}
        />
      )}
      <button className="cmp-row" onClick={onToggle} aria-expanded={open}>
        <ChevronRight size={14} strokeWidth={1.75} className="cmp-chevron" aria-hidden="true" />
        <span
          className="cmp-row-name"
          title={item.label ? `${item.name} (${item.label})` : item.name}
        >
          {item.name}
          {item.label && <span className="cmp-row-label"> {item.label}</span>}
        </span>
        {summary && (
          <span className="cmp-row-summary" title={summary}>
            {summary}
          </span>
        )}
        {item.featureTitle && <span className="cmp-row-feature">{item.featureTitle}</span>}
        {item.managed && <span className="ui-pill">Managed</span>}
        <span className={`ui-pill ${tone}`}>{statusLabel(item.status, "A", "B")}</span>
      </button>
      {open && (
        <div className="cmp-detail">
          {item.note && <p className="cmp-muted">{item.note}</p>}
          {active && <p className="cmp-line">{active[0].toUpperCase() + active.slice(1)}.</p>}
          {item.fields && item.fields.length > 0 && (
            <table className="cmp-fields">
              <thead>
                <tr>
                  <th scope="col">Setting</th>
                  <th scope="col">A</th>
                  <th scope="col">B</th>
                </tr>
              </thead>
              <tbody>
                {item.fields.map((f) => (
                  <tr key={f.name}>
                    <th scope="row">{f.name}</th>
                    <td className={f.a === undefined ? "missing" : ""}>{f.a ?? "Not set"}</td>
                    <td className={f.b === undefined ? "missing" : ""}>{f.b ?? "Not set"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {item.fieldsCut ? (
            <p className="cmp-muted">And {item.fieldsCut.toLocaleString("en-US")} more settings.</p>
          ) : null}
          {item.assignments &&
            (item.assignments.onlyA.length > 0 || item.assignments.onlyB.length > 0) && (
              <div className="cmp-assign">
                {item.assignments.onlyA.length > 0 && (
                  <p className="cmp-line">
                    <strong>Assigned only in A:</strong> {item.assignments.onlyA.join(", ")}
                  </p>
                )}
                {item.assignments.onlyB.length > 0 && (
                  <p className="cmp-line">
                    <strong>Assigned only in B:</strong> {item.assignments.onlyB.join(", ")}
                  </p>
                )}
              </div>
            )}
          {item.lines && item.lines.length > 0 && (
            <pre className="cmp-diff" aria-label="Differences in the file, A to B">
              {item.lines.map((l, i) => (
                <span
                  key={i}
                  className={
                    l.startsWith("- ")
                      ? "del"
                      : l.startsWith("+ ")
                        ? "add"
                        : l === "…"
                          ? "skip"
                          : ""
                  }
                >
                  {l}
                  {"\n"}
                </span>
              ))}
              {item.linesCut && <span className="skip">… the rest is cut short{"\n"}</span>}
            </pre>
          )}
          <div className="cmp-detail-foot">
            {stamps.map((s) => (
              <span key={s.tag} className="cmp-muted">
                {s.tag}: {s.text}
              </span>
            ))}
            {pickable && (
              <button className="studio-btn sm" onClick={() => copy.start([item.key])}>
                <Copy size={14} strokeWidth={1.75} aria-hidden="true" /> Copy to {b}
              </button>
            )}
            {isMetadataRow(item) && <span className="cmp-copy-hint">{METADATA_HINT}</span>}
            <button className="studio-btn sm" onClick={onAsk}>
              <Sparkles size={14} strokeWidth={1.75} aria-hidden="true" /> Ask Roz
            </button>
          </div>
        </div>
      )}
    </li>
  );
}
