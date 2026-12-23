"use client";
import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import {
  countDifference,
  countedThings,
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
import {
  carryCountItems,
  countItemKey,
  countItemLabel,
  countedAmount,
  everyWineKnown,
  hasCountItems,
  recordedAmount,
  undoEffect,
} from "./count-items";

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

type Props = {
  proposal: CountProposalView | CountProposalSummary;
  scope: VenueSelection;
  onChange: (proposal: CountProposalView) => void;
  onReload?: () => void;
  /** False only when this person is known to lack the count grant the server checks on confirm and reject. */
  canDecide?: boolean;
};

/** Review card for one exact-count proposal with Confirm, Reject, Undo, and stale-version handling. */
export function CountProposalCard({ proposal, scope, onChange, onReload, canDecide = true }: Props) {
  const scopeKey = `${scope.businessId}:${scope.venueId}`;
  const [busy, setBusy] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [loadedDetail, setLoadedDetail] = useState<{ scopeKey: string; proposal: CountProposalView } | null>(null);
  const [reason, setReason] = useState("");
  const [said, setNotice] = useState<{ about: string; text: string; isStale: boolean } | null>(null);
  const undoKey = useRef<string | null>(null);
  const newest = useRef(proposal);
  const decisions = useRef(0);
  useEffect(() => { newest.current = proposal; }, [proposal]);

  // Only the items come from what was opened here. Whether it is decided or undone is always as the screen last read it.
  const current = carryCountItems(loadedDetail?.scopeKey === scopeKey ? loadedDetail.proposal : null, proposal);
  const items = hasCountItems(current) ? current.items : null;
  const winesKnown = items !== null && everyWineKnown(items);
  const { summary } = current;
  // A message is about the state it was said in. Once a refresh shows another state, it no longer applies.
  const about = `${current.status}:${current.undoState}`;
  const notice = said?.about === about ? said : null;
  const created = formatVenueTime(current.createdAt);
  const waiting = current.status === "pending";
  const pending = waiting && canDecide;
  const undoable = current.canUndo;
  const executedActive = current.status === "executed" && current.undoState === "not_undone";
  const undoStockBlocked = executedActive && !current.undoEligible;
  const undoPermissionBlocked = executedActive && current.undoEligible && !current.canUndo;

  async function act(action: "confirm" | "reject" | "undo") {
    if (action !== "reject" && !winesKnown) return;
    if (action !== "confirm" && reason.trim() === "") {
      setNotice({ about, text: "Add a short reason first.", isStale: false });
      return;
    }
    if (action === "undo") undoKey.current ??= crypto.randomUUID();
    const body: Record<string, string> = { proposalId: current.id, digest: current.digest };
    if (action !== "confirm") body.reason = reason.trim();
    if (action === "undo" && undoKey.current) body.undoKey = undoKey.current;

    decisions.current += 1;
    setBusy(true);
    setNotice(null);
    const outcome: CountActionOutcome = await postCountDecision(action, scope, body);
    setBusy(false);

    if (outcome.kind === "done") {
      setReason("");
      onChange(carryCountItems(current, outcome.proposal));
      return;
    }
    if (outcome.kind === "refused") {
      setNotice({ about, text: outcome.message, isStale: outcome.isStale });
      return;
    }
    // No clear answer means it may have been saved, so the next step is to look, not to send it again.
    setNotice({ about, text: "There was no clear answer, so this may already have gone through. Show the latest to check.", isStale: true });
  }

  async function fetchProposalDetail(errorText: string) {
    const asked = proposal, decided = decisions.current;
    setLoadingDetail(true);
    const result = await loadCountProposal(scope, current.id);
    setLoadingDetail(false);
    if (result.kind === "loaded") {
      setLoadedDetail({ scopeKey, proposal: result.proposal });
      // A decision or a refresh since this was asked for is newer, so only the items are taken from this answer.
      const overtaken = newest.current !== asked || decisions.current !== decided;
      if (!overtaken) setNotice(null);
      onChange(overtaken ? carryCountItems(result.proposal, newest.current) as CountProposalView : result.proposal);
    } else if (decisions.current === decided) {
      setNotice({ about, text: errorText, isStale: false });
    }
  }

  async function inspectCountItems() {
    await fetchProposalDetail("The amounts couldn’t load. Try again.");
  }

  async function reloadStaleProposal() {
    if (onReload) {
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
          Suggested by Ask Terroir.
        </p>
      </div>

      {items ? (
        <ul className="flex flex-col gap-xs" aria-label="Counted items">
          {items.map((item) => (
            <li key={countItemKey(item)} className="rounded-lg border border-rule bg-surface-raised/90 p-sm text-sm">
              <p className="break-words font-medium text-ink">{countItemLabel(item, items)}</p>
              <p className="mt-2xs text-ink-soft">
                Records say {recordedAmount(item)}, counted {countedAmount(item)} ({countDifference(item)})
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <div className="flex flex-wrap items-center gap-sm rounded-lg border border-rule bg-surface-raised p-sm">
          <PressButton size="sm" busy={loadingDetail} onClick={inspectCountItems}>Check the amounts</PressButton>
          {pending || undoable ? <span className="text-xs text-ink-soft">Look at the amounts before you {pending ? "confirm" : "undo"}.</span> : null}
        </div>
      )}
      {items && !winesKnown ? (
        <div role="status" className="flex flex-wrap items-center gap-sm rounded-lg border border-risk-ink/35 bg-risk-wash p-sm text-body-sm text-risk-ink">
          <p>The producer, vintage and size of these wines aren’t shown{pending || undoable ? `, so this can’t be ${pending ? "confirmed" : "undone"} yet` : ""}.</p>
          <PressButton size="sm" busy={loadingDetail} onClick={inspectCountItems}>Check the wines again</PressButton>
        </div>
      ) : null}

      {current.failureCode ? (
        <p role="status" className="rounded-lg border border-risk-ink/35 bg-risk-wash p-sm text-body-sm text-risk-ink">
          {proposalFailureMessage(current.failureCode)}
        </p>
      ) : null}
      {undoable && items ? (
        <div className="text-sm text-ink-soft">
          <p className="font-medium text-ink">Undoing changes stock like this</p>
          <ul aria-label="What undoing changes" className="mt-2xs flex flex-col gap-2xs">
            {items.map((item) => <li key={countItemKey(item)} className="break-words">{countItemLabel(item, items)}: {undoEffect(item)}</li>)}
          </ul>
        </div>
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
          This can’t be undone, because this stock changed after the count. A bottle was poured, wasted, counted or moved.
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
          {pending ? <PressButton tone="primary" busy={busy} disabled={!winesKnown} onClick={() => act("confirm")}>Confirm count</PressButton> : null}
          {pending ? <PressButton busy={busy} onClick={() => act("reject")}>Reject</PressButton> : null}
          {undoable ? <PressButton tone="danger" busy={busy} disabled={!winesKnown} onClick={() => act("undo")}>Undo count</PressButton> : null}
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
