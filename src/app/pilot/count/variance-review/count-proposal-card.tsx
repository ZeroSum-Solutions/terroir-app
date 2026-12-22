"use client";
import { useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import {
  proposalFailureMessage,
  type CountProposalSummary,
  type CountProposalView,
} from "@/domains/agents";
import styles from "../../service/pilot-flow.module.css";
import {
  loadCountProposal,
  postCountDecision,
  type CountActionOutcome,
  type VenueSelection,
} from "./count-proposal-api";

type CountBasisItem = CountProposalView["items"][number];

const COUNT_STATUS_TEXT: Record<CountProposalSummary["status"], string> = {
  pending: "Waiting for a decision",
  executed: "Count confirmed",
  rejected: "Rejected",
  failed: "Refused by stock",
  stale: "Out of date: stock changed",
};

export function countStatusText(proposal: CountProposalSummary): string {
  return proposal.undoState === "undone" ? "Undone" : COUNT_STATUS_TEXT[proposal.status];
}

export function formatCountItemDelta(item: CountBasisItem): string {
  const diff = item.kind === "bottle"
    ? item.countedRemainingMl - item.expectedRemainingMl
    : item.countedPackages - item.expectedPackages;
  if (diff === 0) return "Match";
  const unit = item.kind === "bottle" ? "ml" : Math.abs(diff) === 1 ? "pkg" : "pkgs";
  return `${diff > 0 ? "+" : ""}${diff} ${unit}`;
}

function formatItemLabel(item: CountBasisItem): string {
  const wine = item.wineName?.trim() || "Unknown wine";
  const kindTag = item.kind === "bottle"
    ? `Bottle ${item.bottleId.slice(-6)}`
    : `Lot ${item.lotId.slice(-6)}`;
  return item.locationLabel ? `${wine} · ${item.locationLabel} · ${kindTag}` : `${wine} · ${kindTag}`;
}

type Props = {
  proposal: CountProposalView | CountProposalSummary;
  scope: VenueSelection;
  onChange: (proposal: CountProposalView) => void;
  onReload?: () => void;
  /** False only when this person is known to lack the count grant the server checks on confirm and reject. */
  canDecide?: boolean;
};

function hasCountItems(proposal: CountProposalView | CountProposalSummary): proposal is CountProposalView {
  return "items" in proposal && Array.isArray(proposal.items);
}

/** Review card for one exact-count proposal with Confirm, Reject, Undo, and stale-version handling. */
export function CountProposalCard({ proposal, scope, onChange, onReload, canDecide = true }: Props) {
  const scopeKey = `${scope.businessId}:${scope.venueId}`;
  const [busy, setBusy] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [loadedDetail, setLoadedDetail] = useState<{ scopeKey: string; proposal: CountProposalView } | null>(null);
  const [reason, setReason] = useState("");
  const [notice, setNotice] = useState<{ text: string; isStale: boolean } | null>(null);
  const undoKey = useRef<string | null>(null);

  const current: CountProposalView | CountProposalSummary = hasCountItems(proposal)
    ? proposal
    : loadedDetail?.scopeKey === scopeKey && loadedDetail.proposal.id === proposal.id
      ? loadedDetail.proposal
      : proposal;
  const items: CountBasisItem[] | null = hasCountItems(current) ? current.items : null;
  const { summary } = current;
  const waiting = current.status === "pending";
  const pending = waiting && canDecide;
  const undoable = current.canUndo;
  const executedActive = current.status === "executed" && current.undoState === "not_undone";
  const undoStockBlocked = executedActive && !current.undoEligible;
  const undoPermissionBlocked = executedActive && current.undoEligible && !current.canUndo;

  async function act(action: "confirm" | "reject" | "undo") {
    if (action === "confirm" && !items) return;
    if (action !== "confirm" && reason.trim() === "") {
      setNotice({ text: "Add a short reason first.", isStale: false });
      return;
    }
    if (action === "undo") undoKey.current ??= crypto.randomUUID();
    const body: Record<string, string> = { proposalId: current.id, digest: current.digest };
    if (action !== "confirm") body.reason = reason.trim();
    if (action === "undo" && undoKey.current) body.undoKey = undoKey.current;

    setBusy(true);
    setNotice(null);
    const outcome: CountActionOutcome = await postCountDecision(action, scope, body);
    setBusy(false);

    if (outcome.kind === "done") {
      setReason("");
      setLoadedDetail({ scopeKey, proposal: outcome.proposal });
      onChange(outcome.proposal);
      return;
    }
    if (outcome.kind === "refused") {
      setNotice({ text: outcome.message, isStale: outcome.isStale });
      return;
    }
    setNotice({ text: "Not saved. Retry: the same request is sent again.", isStale: false });
  }

  async function fetchProposalDetail(errorText: string) {
    setLoadingDetail(true);
    const result = await loadCountProposal(scope, current.id);
    setLoadingDetail(false);
    if (result.kind === "loaded") {
      setLoadedDetail({ scopeKey, proposal: result.proposal });
      setNotice(null);
      onChange(result.proposal);
    } else {
      setNotice({ text: errorText, isStale: false });
    }
  }

  async function inspectCountItems() {
    await fetchProposalDetail("Could not load count items for this proposal.");
  }

  async function reloadStaleProposal() {
    if (onReload) {
      setLoadedDetail(null);
      setNotice(null);
      onReload();
      return;
    }
    await fetchProposalDetail("Could not reload the latest count proposal.");
  }

  return (
    <article
      className="flex min-w-0 flex-col gap-sm rounded-card border border-rule bg-surface p-lg shadow-card"
      data-count-proposal-id={current.id}
      aria-label={`Count proposal ${current.id}`}
    >
      <p className="inline-flex w-fit max-w-full items-center rounded-pill border border-rule-strong/70 bg-surface-raised px-3 py-1 font-mono text-xs font-medium text-ink-soft">
        {countStatusText(current)}{summary.venueName ? ` · ${summary.venueName}` : ""}
      </p>
      <div className="space-y-2xs">
        <h2 className="font-serif text-xl text-ink">
          Count {summary.itemCount} {summary.itemCount === 1 ? "item" : "items"}
        </h2>
        <p className="text-sm text-ink-soft">
          {summary.bottleCount} open {summary.bottleCount === 1 ? "bottle" : "bottles"},{" "}
          {summary.sealedCount} sealed {summary.sealedCount === 1 ? "lot" : "lots"} · Proposed by {current.agentRole}.
        </p>
      </div>

      {items ? (
        <ul className="flex flex-col gap-xs" aria-label="Counted items">
          {items.map((item) => {
            const key = item.kind === "bottle" ? `b:${item.bottleId}` : `s:${item.lotId}:${item.custodyLocationId}`;
            const expectedText = item.kind === "bottle"
              ? `${item.expectedRemainingMl} ml`
              : `${item.expectedPackages} pkg`;
            const observedText = item.kind === "bottle"
              ? `${item.countedRemainingMl} ml`
              : `${item.countedPackages} pkg`;
            const versionTag = item.kind === "bottle" ? `v${item.stateVersion}` : `v${item.postingVersion}`;
            return (
              <li key={key} className="rounded-lg border border-rule bg-surface-raised/90 p-sm text-sm">
                <div className="flex flex-wrap items-center justify-between gap-xs">
                  <span className="font-medium text-ink">{formatItemLabel(item)}</span>
                  <span className={`${styles.mono} rounded-pill border border-rule-strong/60 bg-surface px-2.5 py-0.5 text-xs text-ink-soft`}>
                    {versionTag}
                  </span>
                </div>
                <p className={`${styles.mono} mt-xs text-xs text-ink`}>
                  Expected {expectedText} → Observed {observedText} ({formatCountItemDelta(item)})
                </p>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="flex flex-wrap items-center gap-sm rounded-lg border border-rule bg-surface-raised p-sm">
          <PressButton size="sm" busy={loadingDetail} onClick={inspectCountItems}>Inspect count items</PressButton>
          {pending ? <span className="text-xs text-ink-soft">Inspect items before confirming.</span> : null}
        </div>
      )}

      {current.failureCode ? (
        <p role="status" className="rounded-lg border border-risk-ink/35 bg-risk-wash p-sm text-body-sm text-risk-ink">
          {proposalFailureMessage(current.failureCode)}
        </p>
      ) : null}
      {undoable && summary.undoRestoresWithNewBottles ? (
        <p className="text-sm text-ink-soft">Undoing restores sealed packages as new bottle rows.</p>
      ) : null}
      {waiting && !pending ? (
        <p className="rounded-lg border border-rule bg-surface-raised p-sm text-body-sm text-ink-soft">
          Someone with count access confirms or rejects this. Ask an owner if it should be you.
        </p>
      ) : null}
      {undoStockBlocked ? (
        <p role="status" className="rounded-lg border border-rule bg-surface-raised p-sm text-sm text-ink-soft">
          Undo is unavailable because these items were counted or moved afterward.
        </p>
      ) : null}
      {undoPermissionBlocked ? (
        <p role="status" className="rounded-lg border border-rule bg-surface-raised p-sm text-sm text-ink-soft">
          Undo requires count or correction permission on this venue.
        </p>
      ) : null}

      {pending || undoable ? (
        <label className="flex flex-col gap-xs text-body-sm font-medium text-ink">
          <span>{pending ? "Reason, if you reject" : "Reason, if you undo"}</span>
          <input
            className="min-h-11 rounded-pill border border-rule-strong bg-surface-raised px-md text-base font-normal text-ink transition-colors hover:border-mark/50 focus:bg-surface focus-ring"
            value={reason}
            maxLength={1000}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
      ) : null}

      {pending || undoable ? (
        <div className="flex flex-wrap gap-sm pt-2xs">
          {pending ? <PressButton tone="primary" busy={busy} disabled={!items} onClick={() => act("confirm")}>Confirm count</PressButton> : null}
          {pending ? <PressButton busy={busy} onClick={() => act("reject")}>Reject</PressButton> : null}
          {undoable ? <PressButton tone="danger" busy={busy} onClick={() => act("undo")}>Undo count</PressButton> : null}
        </div>
      ) : null}

      {notice ? (
        <div role="alert" className={notice.isStale ? styles.riskNote : "rounded-lg border border-risk-ink/35 bg-risk-wash p-sm text-sm text-risk-ink"}>
          <p>{notice.isStale ? `Stale version conflict: ${notice.text}` : notice.text}</p>
          {notice.isStale ? (
            <div className="mt-xs">
              <PressButton size="sm" busy={loadingDetail} onClick={reloadStaleProposal}>Reload latest count</PressButton>
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
