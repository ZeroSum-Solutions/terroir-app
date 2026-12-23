"use client";
import { useEffect, useId, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import {
  countDifference,
  countedThings,
  proposalFailureMessage,
  type CountProposalSummary,
  type CountProposalView,
} from "@/domains/agents";
import { decisionState } from "../../today/decision-state";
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
  withDecision,
  type AnyCountProposal,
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
  /** A decision was saved. This is how it left the count. `asked` is the one shown when it was sent. */
  onChange: (proposal: AnyCountProposal, asked: AnyCountProposal) => void;
  /** The count was read on its own. `asked` is the one shown when the read began, so an answer that comes too late can be told. */
  onRead: (read: CountProposalView, asked: AnyCountProposal) => void;
  /** False only when this person is known to lack the count grant the server checks on confirm and reject. */
  canDecide?: boolean;
  /** A reason typed here before and not sent, kept by the page because this card can move between its sections. */
  draft?: string;
  onDraft?: (reason: string) => void;
};

/** Review card for one exact-count proposal with Confirm, Reject, Undo, and stale-version handling. */
export function CountProposalCard({ proposal, scope, onChange, onRead, canDecide = true, draft = "", onDraft }: Props) {
  const scopeKey = `${scope.businessId}:${scope.venueId}`;
  const [busy, setBusy] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [loadedDetail, setLoadedDetail] = useState<{ scopeKey: string; proposal: CountProposalView } | null>(null);
  const [reason, setTyped] = useState(draft);
  const setReason = (text: string) => { setTyped(text); setNoReason(false); onDraft?.(text); };
  const [noReason, setNoReason] = useState(false);
  const noReasonId = useId();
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
  // A message is about the state it was said in. Once another state shows, it is dropped, so it can't come back later.
  const about = decisionState(current);
  const notice = said?.about === about ? said : null;
  if (said && !notice) setNotice(null);
  const created = formatVenueTime(current.createdAt);
  const waiting = current.status === "pending";
  const pending = waiting && canDecide;
  const undoable = current.canUndo;
  const executedActive = current.status === "executed" && current.undoState === "not_undone";
  const undoStockBlocked = executedActive && !current.undoEligible;
  const undoPermissionBlocked = executedActive && current.undoEligible && !current.canUndo;

  if (noReason && !pending && !undoable) setNoReason(false);

  async function act(action: "confirm" | "reject" | "undo") {
    if (action !== "reject" && !winesKnown) return;
    if (action !== "confirm" && reason.trim() === "") {
      setNoReason(true);
      return;
    }
    if (action === "undo") undoKey.current ??= crypto.randomUUID();
    const body: Record<string, string> = { proposalId: current.id, digest: current.digest };
    if (action !== "confirm") body.reason = reason.trim();
    if (action === "undo" && undoKey.current) body.undoKey = undoKey.current;

    decisions.current += 1;
    setBusy(true);
    setNotice(null);
    setNoReason(false);
    const outcome: CountActionOutcome = await postCountDecision(action, scope, body);
    setBusy(false);

    if (outcome.kind === "done") {
      setReason("");
      onChange(withDecision(current, outcome.proposal), proposal);
      return;
    }
    if (outcome.kind === "refused") {
      setNotice({ about, text: outcome.message, isStale: outcome.isStale });
      return;
    }
    // No clear answer means it may have been saved, so the next step is to look, not to send it again.
    setNotice({ about, text: "There was no clear answer, so this may already have gone through. Show the latest to check.", isStale: true });
  }

  /** Reads the count on its own: for its amounts, or to see how it stands after an answer that wasn't clear. */
  async function readAgain(wanted: "amounts" | "latest") {
    const asked = proposal, decided = decisions.current;
    setLoadingDetail(true);
    const result = await loadCountProposal(scope, current.id);
    setLoadingDetail(false);
    if (result.kind === "loaded") {
      const read = result.proposal, listed = newest.current;
      setLoadedDetail({ scopeKey, proposal: read });
      // The page weighs every answer against its list, and reads the list again when they differ.
      onRead(read, asked);
      // A decision sent since has its own message.
      if (decisions.current !== decided) return;
      // It was refreshed meanwhile and doesn't match, so any warning stays until the list has been read again.
      if (listed !== asked && decisionState(listed) !== decisionState(read)) return;
      setNotice(decisionState(read) === about && (wanted === "latest" || notice?.isStale)
        ? { about, text: read.status === "pending" ? "Checked just now: this is still waiting for a decision." : "Checked just now: this has not been undone.", isStale: true }
        : null);
      return;
    }
    if (decisions.current !== decided) return;
    if (wanted === "latest") setNotice({ about, text: "The latest couldn’t load. This may already have been saved or changed. Try again.", isStale: true });
    // A warning that a decision may have gone through still holds, so it isn't replaced by this one.
    else setNotice((shown) => (shown?.about === about && shown.isStale ? shown : { about, text: "The amounts couldn’t load. Try again.", isStale: false }));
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
          <PressButton size="sm" busy={loadingDetail} onClick={() => readAgain("amounts")}>Check the amounts</PressButton>
          {pending || undoable ? <span className="text-xs text-ink-soft">Look at the amounts before you {pending ? "confirm" : "undo"}.</span> : null}
        </div>
      )}
      {items && !winesKnown && (pending || undoable) ? (
        <div role="status" className="flex flex-wrap items-center gap-sm rounded-lg border border-risk-ink/35 bg-risk-wash p-sm text-body-sm text-risk-ink">
          <p>The producer, vintage and size of these wines aren’t shown, so this can’t be {pending ? "confirmed" : "undone"} yet.</p>
          <PressButton size="sm" busy={loadingDetail} onClick={() => readAgain("amounts")}>Check the wines again</PressButton>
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
          {current.undoBlock === "delivery_reversed" ? "This can’t be undone, because a delivery it counted down was taken back out of stock." : "This can’t be undone, because this stock changed after the count."}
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
            aria-invalid={noReason || undefined}
            aria-describedby={noReason ? noReasonId : undefined}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
      ) : null}
      {noReason ? <p id={noReasonId} role="alert" className="text-body-sm text-risk-ink">Add a short reason first.</p> : null}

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
              <PressButton size="sm" busy={loadingDetail} onClick={() => readAgain("latest")}>Show the latest</PressButton>
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
