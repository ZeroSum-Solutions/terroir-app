"use client";
import { useState } from "react";

import type {
  EvidenceCitation,
  ScopedPackageReconciliation,
  ScopedReconciliationView,
} from "@/adapters/pilot/reconciliation";
import styles from "../../service/pilot-flow.module.css";

const formatMl = (value: number) => `${value.toLocaleString("en-US")} ml`;
const formatSignedMl = (value: number) => `${value > 0 ? "+" : ""}${value.toLocaleString("en-US")} ml`;

/** "2026-12-20 23:30 UTC": wines in one report can be compared between different counts. */
const minute = (instant: string) => `${instant.slice(0, 10)} ${instant.slice(11, 16)} UTC`;

const CARD = "rounded-card border border-rule bg-surface p-lg shadow-card";
const PILL = "inline-flex w-fit max-w-full items-center rounded-pill border border-rule-strong/70 bg-surface-raised px-3 py-1 font-mono text-xs font-medium text-ink-soft";
const KPI_TILE = "rounded-lg border border-rule bg-surface-raised/90 p-sm";
const KPI_LABEL = "text-xs font-medium text-ink-soft";
const KPI_VALUE = "mt-2xs block font-mono text-xl font-medium tabular-nums text-ink";

const VIEW_STATUS_LABEL: Record<ScopedReconciliationView["status"], string> = {
  available: "Reconciliation available",
  partial: "Partially unavailable",
  unavailable: "Reconciliation unavailable",
};

function EvidenceList({
  citations,
  selectedId,
  onPick,
}: {
  citations: EvidenceCitation[];
  selectedId: string | null;
  onPick: (citation: EvidenceCitation) => void;
}) {
  const selected = citations.find((item) => item.id === selectedId) ?? null;
  if (citations.length === 0) {
    return <p className="text-sm text-ink-soft">No evidence rows in this window.</p>;
  }
  return (
    <div className="mt-sm flex flex-col gap-xs">
      <ul className="flex flex-col gap-xs">
        {citations.map((citation) => {
          const active = citation.id === selectedId;
          return (
            <li key={citation.id}>
              <button
                type="button"
                aria-pressed={active}
                data-evidence-id={citation.id}
                onClick={() => onPick(citation)}
                className={`flex min-h-11 w-full flex-col items-start rounded-lg border px-sm py-xs text-left text-sm transition-[background,background-color,border-color,color,box-shadow] duration-150 focus-ring ${
                  active
                    ? "border-white/15 [background:var(--t-merlot-gradient)] text-white [box-shadow:var(--t-shadow-merlot)]"
                    : "border-rule bg-surface text-ink hover:border-mark/50 hover:bg-surface-raised"
                }`}
              >
                <span className="font-medium">{citation.label}</span>
                <span className={`${styles.mono} text-xs ${active ? "text-white/80" : "text-ink-soft"}`}>
                  {citation.detail}
                  {citation.occurredAt ? ` · ${citation.occurredAt}` : ""}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {selected ? (
        <div role="region" aria-label="Selected evidence" className="rounded-lg border border-rule bg-surface-raised p-sm text-sm">
          <p className="font-medium text-ink">{selected.label}</p>
          <p className="text-ink-soft">{selected.detail}</p>
          <p className={`${styles.mono} text-xs text-ink-soft`}>
            ID {selected.id}{selected.occurredAt ? ` · ${selected.occurredAt}` : ""}
          </p>
        </div>
      ) : null}
    </div>
  );
}

function PackageWindowLine({ window }: { window: ScopedPackageReconciliation["window"] }) {
  if (!window) return null;
  const closing = <time dateTime={window.cutoff}>{minute(window.cutoff)}</time>;
  return (
    <p data-package-window className={`${styles.mono} mt-xs text-xs text-ink-soft`}>
      {window.openingAt ? (
        <>
          {window.openingBasis === "first_delivery" ? "No stock at " : "Counted "}
          <time dateTime={window.openingAt}>{minute(window.openingAt)}</time>
          {window.openingBasis === "first_delivery" ? ", then counted " : " to "}{closing}
        </>
      ) : window.closingSessionIds.length > 0 ? (
        <>Counted {closing}, with no earlier count to compare</>
      ) : (
        <>Not counted by {closing}</>
      )}
    </p>
  );
}

function PackageNote({ note }: { note?: string }) {
  return note ? <p role="note" className={`${styles.riskNote} mt-sm`}>{note}</p> : null;
}

function PackageReconciliationCard({
  pkg,
  selectedId,
  onPick,
}: {
  pkg: ScopedPackageReconciliation;
  selectedId: string | null;
  onPick: (citation: EvidenceCitation) => void;
}) {
  if (pkg.status === "unavailable") {
    return (
      <article className={CARD} data-package-id={pkg.packageId} data-reconciliation-status="unavailable">
        <p className={PILL}>Unavailable · {pkg.reason === "ambiguous_revision" ? "Ambiguous history" : "Incomplete history"}</p>
        <h3 className="mt-sm font-serif text-xl text-ink">{pkg.label}</h3>
        <PackageWindowLine window={pkg.window} />
        <p role="status" className={`${styles.riskNote} mt-sm`}>{pkg.message}</p>
        <PackageNote note={pkg.note} />
        <dl className="my-md grid grid-cols-2 gap-sm sm:grid-cols-4">
          <div className={KPI_TILE}><dt className={KPI_LABEL}><span>Observed count</span></dt><dd className={KPI_VALUE}><strong>{pkg.counted === null ? "Not counted" : formatMl(pkg.counted)}</strong></dd></div>
          <div className={KPI_TILE}><dt className={KPI_LABEL}><span>Expected</span></dt><dd className={KPI_VALUE}><strong>Unavailable</strong></dd></div>
          <div className={KPI_TILE}><dt className={KPI_LABEL}><span>Attributed</span></dt><dd className={KPI_VALUE}><strong>Unavailable</strong></dd></div>
          <div className={KPI_TILE}><dt className={KPI_LABEL}><span>Unexplained</span></dt><dd className={KPI_VALUE}><strong>Unavailable</strong></dd></div>
        </dl>
        <details>
          <summary className="font-medium">Evidence rows ({pkg.citations.length})</summary>
          <EvidenceList citations={pkg.citations} selectedId={selectedId} onPick={onPick} />
        </details>
      </article>
    );
  }

  return (
    <article className={CARD} data-package-id={pkg.packageId} data-reconciliation-status="available">
      <p className={PILL}>Available · Opening {formatMl(pkg.openingMl)}</p>
      <h3 className="mt-sm font-serif text-xl text-ink">{pkg.label}</h3>
      <PackageWindowLine window={pkg.window} />
      <PackageNote note={pkg.note} />
      <dl className="my-md grid grid-cols-2 gap-sm sm:grid-cols-4">
        <div className={KPI_TILE}><dt className={KPI_LABEL}><span>Expected</span></dt><dd className={KPI_VALUE}><strong>{formatMl(pkg.expected)}</strong></dd></div>
        <div className={KPI_TILE}><dt className={KPI_LABEL}><span>Counted</span></dt><dd className={KPI_VALUE}><strong>{formatMl(pkg.counted)}</strong></dd></div>
        <div className={KPI_TILE}><dt className={KPI_LABEL}><span>Attributed</span></dt><dd className={KPI_VALUE}><strong>{formatSignedMl(pkg.attributed)}</strong></dd></div>
        <div className={KPI_TILE}><dt className={KPI_LABEL}><span>Unexplained</span></dt><dd className={KPI_VALUE}><strong>{formatSignedMl(pkg.unexplained)}</strong></dd></div>
      </dl>
      <p className="text-sm text-ink-soft">
        Variance <span className={styles.mono}>{formatSignedMl(pkg.variance)}</span>
        {pkg.linkedCount > 0 ? ` · ${pkg.linkedCount} linked sale+pour ${pkg.linkedCount === 1 ? "pair" : "pairs"} counted once.` : "."}
      </p>
      {pkg.candidates.length > 0 ? (
        <ul className="mt-sm flex flex-col gap-xs" aria-label="Movement explanations">
          {pkg.candidates.map((candidate, idx) => (
            <li key={`${candidate.kind}-${idx}`} className="rounded-lg border border-rule bg-surface-raised p-sm text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-xs">
                <span className="font-medium text-ink">{candidate.label}</span>
                <span className={styles.mono}>{formatSignedMl(candidate.attributedMl)}</span>
              </div>
              <div className="mt-xs flex flex-wrap gap-xs">
                {candidate.citations.map((citation) => (
                  <button
                    key={citation.id}
                    type="button"
                    onClick={() => onPick(citation)}
                    className={`${styles.mono} min-h-11 rounded-pill border border-rule-strong [background:var(--t-btn-glass-bg)] px-3.5 text-body-sm font-medium text-ink [box-shadow:var(--t-btn-glass-shadow)] backdrop-blur-md transition-[background-color,border-color,box-shadow] duration-150 hover:border-mark/50 hover:bg-surface focus-ring`}
                  >
                    {citation.label}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-sm text-sm text-ink-soft">No candidate variance explanations in this window.</p>
      )}
      <details className="mt-md">
        <summary className="font-medium">Evidence rows ({pkg.citations.length})</summary>
        <EvidenceList citations={pkg.citations} selectedId={selectedId} onPick={onPick} />
      </details>
    </article>
  );
}

export type VarianceReviewPanelProps = {
  view: ScopedReconciliationView;
  onSelectCitation?: (citation: EvidenceCitation) => void;
  heading?: string;
};

/** Closing-shift reconciliation explanation panel with expandable evidence rows. */
export function VarianceReviewPanel({
  view,
  onSelectCitation,
  heading = "Closing-shift reconciliation",
}: VarianceReviewPanelProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  function handlePick(citation: EvidenceCitation) {
    setSelectedId((current) => (current === citation.id ? null : citation.id));
    onSelectCitation?.(citation);
  }

  return (
    <section aria-label={heading} className="flex flex-col gap-md">
      <header className={CARD}>
        <p className={PILL}>{VIEW_STATUS_LABEL[view.status]}</p>
        <h2 className="mt-sm font-serif text-xl text-ink">{heading}</h2>
        <p className="mt-xs text-sm text-ink">
          Exact count records observed quantity; reconciliation explains movements separately.
        </p>
        <p className={`${styles.mono} mt-xs text-xs text-ink-soft`}>
          Window: <time dateTime={view.openingAt}>{view.openingAt}</time> to{" "}
          Cutoff <time dateTime={view.cutoff}>{view.cutoff}</time>
        </p>
        {view.packages.some((pkg) => pkg.window) ? (
          <p className="mt-xs text-sm text-ink-soft">Each wine is compared between its own two counts. Their times are on its card.</p>
        ) : null}
        {view.isSyntheticDemo ? (
          <p role="note" className="mt-sm rounded-lg border border-rule bg-surface-raised px-sm py-xs text-sm text-ink-soft">
            <strong>{view.scenarioLabel ?? "Synthetic demo"}:</strong>{" "}
            {view.scenarioNotice ?? "Synthetic scenario computed live through reconcile()."}
          </p>
        ) : null}
        {view.status === "unavailable" ? (
          <p role="status" className={`${styles.riskNote} mt-sm`}>
            Reconciliation unavailable: {view.unavailableReason ?? "History is incomplete for this shift window."}
          </p>
        ) : view.status === "partial" && view.unavailableReason ? (
          <p role="status" className={`${styles.riskNote} mt-sm`}>{view.unavailableReason}</p>
        ) : null}
      </header>
      {view.packages.map((pkg) => (
        <PackageReconciliationCard key={pkg.packageId} pkg={pkg} selectedId={selectedId} onPick={handlePick} />
      ))}
    </section>
  );
}
