import React, { useEffect, useState } from "react";
import { ArrowRight, CircleAlert, X } from "lucide-react";
import type { CompareResult } from "./compare-types";
import {
  changeDetail,
  confirmIntro,
  confirmTitle,
  nothingText,
  planSummary,
  productionText,
  queueLabel,
  queuedText,
  toPending,
  neverDeletes,
  type CopyResult,
} from "./compare-copy-logic";
import { useStudioTray } from "../../hooks/useStudioTray";
import StateView from "../ui/StateView";
import StatusIcon from "../ui/StatusIcon";
import "./compare-copy.css";

type Load =
  | { status: "loading" }
  | { status: "error"; error: string }
  | { status: "ready"; plan: CopyResult };

interface CompareCopyDialogProps {
  result: CompareResult;
  /** The compare rows to copy (`config:…` keys). */
  keys: string[];
  /** B's username (lowercased for its tray) and whether it is a production org. */
  bUsername: string;
  production: boolean;
  onClose: () => void;
  /** Make B the selected org and open its tray for review. */
  onReviewInB: () => void;
}

/**
 * Confirm for Copy to B: reads B live, lists what would be queued and what is left out and
 * why, then queues the changes into B's tray. It writes nothing to either org.
 */
export default function CompareCopyDialog({
  result,
  keys,
  bUsername,
  production,
  onClose,
  onReviewInB,
}: CompareCopyDialogProps) {
  const tray = useStudioTray();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [queued, setQueued] = useState<number | null>(null);
  const bLabel = result.b.label;

  useEffect(() => {
    let gone = false;
    setLoad({ status: "loading" });
    window.lscApi
      .studioCompareFixes(result.b.org, keys, { a: result.a.label, b: bLabel })
      .then((r) => {
        if (gone) return;
        const error = r.error || r.data?.error;
        if (error) setLoad({ status: "error", error });
        else setLoad({ status: "ready", plan: r.data as CopyResult });
      })
      .catch((err) => {
        if (!gone)
          setLoad({ status: "error", error: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      gone = true;
    };
  }, [result.b.org, keys, attempt]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const plan = load.status === "ready" ? load.plan : null;
  const queue = () => {
    if (!plan) return;
    tray.queue(bUsername, toPending(plan));
    setQueued(plan.changes.length);
  };

  return (
    <div className="studio-modal-backdrop" onClick={onClose}>
      <div
        className="studio-modal cmp-copy"
        role="dialog"
        aria-label={confirmTitle(keys.length, bLabel)}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="studio-modal-header">
          <h2 className="studio-inspector-title">{confirmTitle(keys.length, bLabel)}</h2>
          <button className="ui-icon-btn" onClick={onClose} title="Close" aria-label="Close">
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {queued !== null ? (
          <>
            <StateView
              kind="empty"
              icon={ArrowRight}
              layout="inline"
              title={queuedText(queued, bLabel)}
              detail={`Review ${queued === 1 ? "it" : "them"} there before anything is written.`}
            />
            <div className="studio-modal-actions">
              <button className="studio-btn" onClick={onClose}>
                Stay here
              </button>
              <button className="studio-btn primary" onClick={onReviewInB}>
                Switch to {bLabel} and review
              </button>
            </div>
          </>
        ) : load.status === "loading" ? (
          <StateView
            kind="loading"
            layout="inline"
            className="studio-modal-state"
            title={`Reading ${bLabel} to see what would change…`}
          />
        ) : load.status === "error" ? (
          <>
            <StateView
              kind="error"
              layout="inline"
              className="studio-modal-state"
              title="Couldn't work out the changes"
              detail={load.error}
            />
            <div className="studio-modal-actions">
              <button className="studio-btn" onClick={onClose}>
                Close
              </button>
              <button className="studio-btn primary" onClick={() => setAttempt((n) => n + 1)}>
                Retry
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="cmp-copy-intro">{confirmIntro(bLabel)}</p>
            {production && (
              <p className="cmp-copy-prod">
                <StatusIcon tone="warning" size={16} />
                <span>{productionText(bLabel)}</span>
              </p>
            )}
            <p className="cmp-muted">
              {planSummary(load.plan)}. {neverDeletes(bLabel)}
            </p>

            {load.plan.changes.length > 0 && (
              <section>
                <h3 className="ui-section-title">
                  Will be queued <span className="count">{load.plan.changes.length}</span>
                </h3>
                <ul className="cmp-copy-list">
                  {load.plan.changes.map((c, i) => (
                    <li key={`${c.key}:${i}`}>
                      <span className="cmp-copy-what">{c.fix.label}</span>
                      <span className="cmp-copy-detail">{changeDetail(c.fix)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {load.plan.notes.length > 0 && (
              <section>
                <h3 className="ui-section-title">
                  Worth knowing <span className="count">{load.plan.notes.length}</span>
                </h3>
                <ul className="cmp-copy-list">
                  {load.plan.notes.map((n, i) => (
                    <li key={`${n.key}:${i}`}>
                      <span className="cmp-copy-what">{n.name}</span>
                      <span className="cmp-copy-detail">{n.text}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {load.plan.skipped.length > 0 && (
              <section>
                <h3 className="ui-section-title">
                  Left out <span className="count">{load.plan.skipped.length}</span>
                </h3>
                <ul className="cmp-copy-list">
                  {load.plan.skipped.map((s, i) => (
                    <li key={`${s.key}:${i}`}>
                      <span className="cmp-copy-what">{s.name}</span>
                      <span className="cmp-copy-detail">{s.why}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {load.plan.changes.length === 0 && (
              <StateView
                kind="empty"
                icon={CircleAlert}
                layout="inline"
                title={nothingText}
                detail="Every selected row was left out, for the reasons above."
              />
            )}

            <div className="studio-modal-actions">
              <button className="studio-btn" onClick={onClose}>
                Cancel
              </button>
              <button
                className="studio-btn primary"
                onClick={queue}
                disabled={load.plan.changes.length === 0}
              >
                {queueLabel(load.plan.changes.length)}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
