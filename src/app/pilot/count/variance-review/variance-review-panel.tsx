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
                className={`flex w-full flex-col items-start rounded-md border px-sm py-xs text-left text-sm ${
                  active ? styles.selectedButton : "border-edge bg-surface text-ink hover:bg-surface-raised"
                }`}
              >
                <span className="font-medium">{citation.label}</span>
                <span className={`${styles.mono} text-xs text-ink-soft`}>
                  {citation.detail}
                  {citation.occurredAt ? ` · ${citation.occurredAt}` : ""}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {selected ? (
        <div role="region" aria-label="Selected evidence" className="rounded-md border border-edge bg-surface-raised p-sm text-sm">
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
      <article className={styles.card} data-package-id={pkg.packageId} data-reconciliation-status="unavailable">
        <p className={styles.location}>Unavailable · {pkg.reason === "ambiguous_revision" ? "Ambiguous history" : "Incomplete history"}</p>
        <h3 className="mt-xs font-serif text-xl">{pkg.label}</h3>
        <p role="status" className={`${styles.riskNote} mt-sm`}>{pkg.message}</p>
        <dl className={styles.facts}>
          <div><dt><span>Observed count</span></dt><dd><strong>{formatMl(pkg.counted)}</strong></dd></div>
          <div><dt><span>Expected</span></dt><dd><strong>Unavailable</strong></dd></div>
          <div><dt><span>Attributed</span></dt><dd><strong>Unavailable</strong></dd></div>
          <div><dt><span>Unexplained</span></dt><dd><strong>Unavailable</strong></dd></div>
        </dl>
        <details>
          <summary className="font-medium">Evidence rows ({pkg.citations.length})</summary>
          <EvidenceList citations={pkg.citations} selectedId={selectedId} onPick={onPick} />
        </details>
      </article>
    );
  }

  return (
    <article className={styles.card} data-package-id={pkg.packageId} data-reconciliation-status="available">
      <p className={styles.location}>Available · Opening {formatMl(pkg.openingMl)}</p>
      <h3 className="mt-xs font-serif text-xl">{pkg.label}</h3>
      <dl className={styles.facts}>
        <div><dt><span>Expected</span></dt><dd><strong>{formatMl(pkg.expected)}</strong></dd></div>
        <div><dt><span>Counted</span></dt><dd><strong>{formatMl(pkg.counted)}</strong></dd></div>
        <div><dt><span>Attributed</span></dt><dd><strong>{formatSignedMl(pkg.attributed)}</strong></dd></div>
        <div><dt><span>Unexplained</span></dt><dd><strong>{formatSignedMl(pkg.unexplained)}</strong></dd></div>
      </dl>
      <p className="text-sm text-ink-soft">
        Variance <span className={styles.mono}>{formatSignedMl(pkg.variance)}</span>
        {pkg.linkedCount > 0 ? ` · ${pkg.linkedCount} linked sale+pour ${pkg.linkedCount === 1 ? "pair" : "pairs"} counted once.` : "."}
      </p>
      {pkg.candidates.length > 0 ? (
        <ul className="mt-sm flex flex-col gap-xs" aria-label="Movement explanations">
          {pkg.candidates.map((candidate, idx) => (
            <li key={`${candidate.kind}-${idx}`} className="rounded-md border border-edge bg-surface-raised p-sm text-sm">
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
                    className={`${styles.mono} rounded border border-edge bg-surface px-xs py-0.5 text-xs text-ink hover:bg-surface-raised`}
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
      <header className={styles.card}>
        <p className={styles.location}>{VIEW_STATUS_LABEL[view.status]}</p>
        <h2 className="mt-xs font-serif text-xl">{heading}</h2>
        <p className="mt-xs text-sm text-ink">
          Exact count records observed quantity; reconciliation explains movements separately.
        </p>
        <p className={`${styles.mono} mt-xs text-xs text-ink-soft`}>
          Window: <time dateTime={view.openingAt}>{view.openingAt}</time> to{" "}
          Cutoff <time dateTime={view.cutoff}>{view.cutoff}</time>
        </p>
        {view.isSyntheticDemo ? (
          <p role="note" className="mt-sm rounded-md border border-edge bg-surface-raised px-sm py-xs text-sm text-ink-soft">
            <strong>{view.scenarioLabel ?? "Synthetic demo"}:</strong>{" "}
            {view.scenarioNotice ?? "Synthetic scenario computed live through reconcile()."}
          </p>
        ) : null}
        {view.status === "unavailable" ? (
          <p role="status" className={`${styles.riskNote} mt-sm`}>
            Reconciliation unavailable: {view.unavailableReason ?? "History is incomplete for this shift window."}
          </p>
        ) : null}
      </header>
      {view.packages.map((pkg) => (
        <PackageReconciliationCard key={pkg.packageId} pkg={pkg} selectedId={selectedId} onPick={handlePick} />
      ))}
    </section>
  );
}
