"use client";
import { useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import {
  proposalFailureMessage,
  type CountProposalSummary,
  type CountProposalView,
} from "@/domains/agents";
import { formatVenueTime } from "../../today/venue-time";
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
  failed: "Not saved",
  stale: "Out of date: stock changed",
};

export function countStatusText(proposal: CountProposalSummary): string {
  return proposal.undoState === "undone" ? "Undone" : COUNT_STATUS_TEXT[proposal.status];
}

export function formatCountItemDelta(item: CountBasisItem): string {
  const diff = item.kind === "bottle"
    ? item.countedRemainingMl - item.expectedRemainingMl
    : item.countedPackages - item.expectedPackages;
  if (diff === 0) return "no difference";
  return item.kind === "bottle" ? `${Math.abs(diff).toLocaleString("en-US")} ml ${diff > 0 ? "more" : "less"}`
    : `${Math.abs(diff)} ${diff > 0 ? "more" : "fewer"}`;
}

function itemLabel(item: CountBasisItem): string {
  return [item.wineName?.trim() || "Unknown wine", item.locationLabel, item.kind === "bottle" ? "open bottle" : "sealed bottles"].filter(Boolean).join(" · ");
}

/** A short code is added only when two counted things would otherwise read the same. */
function formatItemLabel(item: CountBasisItem, items: readonly CountBasisItem[]): string {
  const label = itemLabel(item);
  if (items.filter((other) => itemLabel(other) === label).length < 2) return label;
  return `${label} ${(item.kind === "bottle" ? item.bottleId : item.lotId).slice(-6)}`;
}

/** "1 open bottle and 2 sealed wines", naming only what was counted. */
function countedThings({ bottleCount, sealedCount, itemCount }: CountProposalSummary["summary"]): string {
  const parts = [
    ...(bottleCount > 0 ? [`${bottleCount} open ${bottleCount === 1 ? "bottle" : "bottles"}`] : []),
    ...(sealedCount > 0 ? [`${sealedCount} sealed ${sealedCount === 1 ? "wine" : "wines"}`] : []),
  ];
  return parts.join(" and ") || `${itemCount} ${itemCount === 1 ? "item" : "items"}`;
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
  const created = formatVenueTime(current.createdAt);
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
    setNotice({ text: "That didn’t go through. Try again: it can’t be saved twice.", isStale: false });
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
    await fetchProposalDetail("The amounts couldn’t load. Try again.");
  }

  async function reloadStaleProposal() {
    if (onReload) {
      setLoadedDetail(null);
      setNotice(null);
      onReload();
      return;
    }
    await fetchProposalDetail("The latest version couldn’t load. Try again.");
  }

  return (
    <article
      className="flex min-w-0 flex-col gap-sm rounded-card border border-rule bg-surface p-lg shadow-card"
      data-count-proposal-id={current.id}
      aria-label={`Count of ${countedThings(summary)}${summary.venueName ? ` at ${summary.venueName}` : ""}`}
    >
      <p className="break-words text-body-sm text-ink-soft">
        <span className="font-medium text-ink">{countStatusText(current)}</span>
        {summary.venueName ? ` · ${summary.venueName}` : ""}{created ? ` · ${created}` : ""}
      </p>
      <div className="space-y-2xs">
        <h3 className="font-serif text-xl text-ink">
          Save a count of {countedThings(summary)}
        </h3>
        <p className="text-sm text-ink-soft">
          Suggested by the Terroir assistant.
        </p>
      </div>

      {items ? (
        <ul className="flex flex-col gap-xs" aria-label="Counted items">
          {items.map((item) => {
            const key = item.kind === "bottle" ? `b:${item.bottleId}` : `s:${item.lotId}:${item.custodyLocationId}`;
            const expectedText = item.kind === "bottle"
              ? `${item.expectedRemainingMl} ml`
              : `${item.expectedPackages} sealed`;
            const observedText = item.kind === "bottle"
              ? `${item.countedRemainingMl} ml`
              : `${item.countedPackages} sealed`;
            return (
              <li key={key} className="rounded-lg border border-rule bg-surface-raised/90 p-sm text-sm">
                <p className="break-words font-medium text-ink">{formatItemLabel(item, items)}</p>
                <p className="mt-2xs text-ink-soft">
                  Records say {expectedText}, counted {observedText} ({formatCountItemDelta(item)})
                </p>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="flex flex-wrap items-center gap-sm rounded-lg border border-rule bg-surface-raised p-sm">
          <PressButton size="sm" busy={loadingDetail} onClick={inspectCountItems}>Check the amounts</PressButton>
          {pending ? <span className="text-xs text-ink-soft">Look at the amounts before you confirm.</span> : null}
        </div>
      )}

      {current.failureCode ? (
        <p role="status" className="rounded-lg border border-risk-ink/35 bg-risk-wash p-sm text-body-sm text-risk-ink">
          {proposalFailureMessage(current.failureCode)}
        </p>
      ) : null}
      {undoable && summary.undoRestoresWithNewBottles ? (
        <p className="text-sm text-ink-soft">Undoing puts the sealed bottles back as new entries in stock.</p>
      ) : null}
      {waiting && !pending ? (
        <p className="rounded-lg border border-rule bg-surface-raised p-sm text-body-sm text-ink-soft">
          Someone with count access confirms or rejects this. Ask an owner if it should be you.
        </p>
      ) : null}
      {undoStockBlocked ? (
        <p role="status" className="rounded-lg border border-rule bg-surface-raised p-sm text-sm text-ink-soft">
          This can’t be undone, because these bottles were counted or moved afterwards.
        </p>
      ) : null}
      {undoPermissionBlocked ? (
        <p role="status" className="rounded-lg border border-rule bg-surface-raised p-sm text-sm text-ink-soft">
          Undoing needs access to counts or corrections here. Ask the restaurant’s owner if you need it.
        </p>
      ) : null}

      {pending || undoable ? (
        <label className="flex flex-col gap-xs text-body-sm font-medium text-ink">
          <span>{pending ? "Reason, if you reject" : "Reason, if you undo"}</span>
          <input
            className="min-h-12 rounded-[14px] border border-edge bg-surface px-md text-base font-normal text-ink focus-ring"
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
          <p>{notice.text}</p>
          {notice.isStale ? (
            <div className="mt-xs">
              <PressButton size="sm" busy={loadingDetail} onClick={reloadStaleProposal}>Show the latest</PressButton>
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
