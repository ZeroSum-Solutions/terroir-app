"use client";
import { packageWord } from "@/lib/pilot/package-words";
import { useEffect, useId, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { proposalFailureMessage, type ProposalView } from "@/domains/agents";
import { COUNTED_DELIVERY_WORDS } from "@/domains/agents/counted-delivery-words";
import { formatReceiptCost, receiptCostSchema } from "@/domains/pilot/receiving/cost";
import { decisionState } from "./decision-state";
import { loadCost, loadProposal, postDecision, type ActionOutcome, type VenueSelection } from "./today-api";
import { formatVenueTime } from "./venue-time";

const STATUS_TEXT: Record<ProposalView["status"], string> = {
  pending: "Waiting for a decision", executed: "Received", rejected: "Rejected",
  failed: "Not saved", stale: "Out of date: the product or draft changed",
};

export function statusText(proposal: ProposalView): string {
  return proposal.undoState === "undone" ? "Undone" : STATUS_TEXT[proposal.status];
}

export function formatProposalWine(summary: ProposalView["summary"]): string {
  const names = [summary.producerName, summary.wineName]
    .filter((part): part is string => typeof part === "string" && part.length > 0);
  if (names.length === 0) return "Unknown wine";
  const vintage = summary.vintageKind === "year" && summary.vintageYear !== null
    ? String(summary.vintageYear)
    : summary.vintageKind === "non_vintage" ? "NV" : "Vintage unknown";
  const format = summary.volumeMl !== null
    ? `${summary.volumeMl} ml${summary.packageKind ? ` ${packageWord(summary.packageKind, 1)}` : ""}`
    : "Format unknown";
  return [...names, vintage, format].join(" · ");
}

export function formatStockEffect(proposal: ProposalView): string {
  const count = proposal.summary.packageCount;
  if (proposal.undoState === "undone") {
    return count !== null ? `Reversed (+${count} receipt undone). ` : "Receipt reversed. ";
  }
  if (proposal.status === "pending") {
    return count !== null ? `Adds +${count} to venue stock when confirmed. ` : "";
  }
  if (proposal.status === "executed") {
    return count !== null ? `Added +${count} to venue stock. ` : "";
  }
  return "No stock changed. ";
}

export function formatCost(cost: unknown): string | null {
  const parsed = receiptCostSchema.safeParse(cost);
  return parsed.success ? formatReceiptCost(parsed.data) : null;
}

/** `canDecide` is false only when this person is known to lack the receive grant the server checks on confirm and reject. */
type Props = {
  proposal: ProposalView;
  scope: VenueSelection;
  /** A decision was saved. This is how it left the receipt. `asked` is the one shown when it was sent. */
  onChange: (proposal: ProposalView, asked: ProposalView) => void;
  /** The receipt was read again. `asked` is the one shown when the read began, so an answer that comes too late can be told. */
  onRead: (read: ProposalView, asked: ProposalView) => void;
  canDecide?: boolean;
  /** A reason typed here before and not sent, kept by the page because this card can move between its sections. */
  draft?: string;
  onDraft?: (reason: string) => void;
};

/** One proposal and the decisions a person can take on it. */
export function ProposalCard({ proposal, scope, onChange, onRead, canDecide = true, draft = "", onDraft }: Props) {
  const [busy, setBusy] = useState(false);
  const [loadingCost, setLoadingCost] = useState(false);
  const [said, setNotice] = useState<{ about: string; text: string; canCheck: boolean } | null>(null);
  const [checking, setChecking] = useState(false);
  const [reason, setTyped] = useState(draft);
  const setReason = (text: string) => { setTyped(text); setNoReason(false); onDraft?.(text); };
  const [noReason, setNoReason] = useState(false);
  const noReasonId = useId();
  const [cost, setCost] = useState<string | null>(null);
  const [costFailed, setCostFailed] = useState(false);
  // Retained across retries: a repeated undo with this key replays, never doubles.
  const undoKey = useRef<string | null>(null);
  const newest = useRef(proposal);
  const decisions = useRef(0);
  useEffect(() => { newest.current = proposal; }, [proposal]);
  const { summary } = proposal;
  // A message is about the state it was said in. Once another state shows, it is dropped, so it can't come back later.
  const about = decisionState(proposal);
  const notice = said?.about === about ? said : null;
  if (said && !notice) setNotice(null);
  const waiting = proposal.status === "pending";
  // A prepared-cost proposal is decided by its creator under the private grant, not the receive grant (0172, agent_internal.authorize).
  const pending = waiting && (canDecide || proposal.kind === "receive.commit_prepared_cost");
  const created = formatVenueTime(proposal.createdAt);
  const undoable = proposal.canUndo;
  const executedActive = proposal.status === "executed" && proposal.undoState === "not_undone";
  const undoStockBlocked = executedActive && !proposal.undoEligible;
  const undoPermissionBlocked = executedActive && proposal.undoEligible && !proposal.canUndo;
  const quantityLabel = summary.packageCount === null
    ? "Receive unknown quantity"
    : `Receive ${summary.packageCount} ${packageWord(summary.packageKind, summary.packageCount)}`;

  if (noReason && !pending && !undoable) setNoReason(false);

  async function act(action: "confirm" | "reject" | "undo") {
    if (action !== "confirm" && reason.trim() === "") { setNoReason(true); return; }
    if (action === "undo") undoKey.current ??= crypto.randomUUID();
    const body: Record<string, string> = { proposalId: proposal.id, digest: proposal.digest };
    if (action !== "confirm") body.reason = reason.trim();
    if (action === "undo" && undoKey.current) body.undoKey = undoKey.current;
    decisions.current += 1;
    setBusy(true); setNotice(null); setNoReason(false);
    const outcome: ActionOutcome = await postDecision(action, scope, body);
    setBusy(false);
    if (outcome.kind === "done") { setReason(""); onChange(outcome.proposal, proposal); return; }
    // No clear answer means it may have been saved, so the next step is to look, not to send it again.
    setNotice(outcome.kind === "refused"
      ? { about, text: outcome.message, canCheck: outcome.isStale }
      : { about, text: "There was no clear answer, so this may already have been saved. Show the latest to check.", canCheck: true });
  }

  async function showLatest() {
    const decided = decisions.current;
    setChecking(true);
    const latest = await loadProposal(scope, proposal.id);
    setChecking(false);
    const listed = newest.current;
    // The page weighs every answer against its list, and reads the list again when they differ.
    if (latest) onRead(latest, proposal);
    // A decision sent since has its own message.
    if (decisions.current !== decided) return;
    if (!latest) { setNotice({ about, text: "The latest couldn’t load. This may already have been saved or changed. Try again.", canCheck: true }); return; }
    // It was refreshed meanwhile and doesn't match, so any warning stays until the list has been read again.
    if (listed !== proposal && decisionState(listed) !== decisionState(latest)) return;
    setNotice(decisionState(latest) === about ? { about, text: latest.status === "pending" ? "Checked just now: this is still waiting for a decision." : "Checked just now: this has not been undone.", canCheck: true } : null);
  }

  async function showCost() {
    setLoadingCost(true); setCostFailed(false);
    try {
      const answer = await loadCost(scope, proposal.id);
      if (answer.kind === "unavailable") { setCostFailed(true); return; }
      setCost(answer.kind === "loaded" ? formatCost(answer.cost.cost) ?? "No cost on this proposal." : "Cost is not available to you.");
    } finally {
      setLoadingCost(false);
    }
  }

  return (
    <article
      className="flex min-w-0 flex-col gap-sm rounded-card border border-rule bg-surface p-lg shadow-card"
      data-proposal-id={proposal.id}
      aria-label={`Receipt: ${formatProposalWine(summary)}`}
    >
      <p className="break-words text-body-sm text-ink-soft">
        <span className="font-medium text-ink">{statusText(proposal)}</span>
        {summary.venueName ? ` · ${summary.venueName}` : ""}{created ? ` · ${created}` : ""}
      </p>
      <div className="space-y-2xs">
        <h3 className="font-serif text-xl text-ink">{quantityLabel}</h3>
        <p className="break-words font-medium text-ink">{formatProposalWine(summary)}</p>
      </div>
      <p className="break-words rounded-lg border border-rule bg-surface-raised p-sm text-body-sm text-ink-soft">
        {formatStockEffect(proposal)}
        Reference: {summary.sourceRef ?? "not given"}. {proposal.proposer === "agent" ? "Suggested by Ask Terroir." : "Sent for a decision by a team member."}
      </p>
      {proposal.failureCode ? (
        <p role="status" className="rounded-lg border border-risk-ink/35 bg-risk-wash p-sm text-body-sm text-risk-ink">
          {proposalFailureMessage(proposal.failureCode)}
        </p>
      ) : null}
      {summary.hasCost && proposal.createdByMe ? (
        <div className="flex flex-wrap items-center gap-sm text-body-sm text-ink">
          {cost ?? <PressButton size="sm" busy={loadingCost} onClick={showCost}>Show cost</PressButton>}
          {costFailed ? <p role="alert">The cost couldn’t load. Try again.</p> : null}
        </div>
      ) : null}
      {undoStockBlocked ? (
        <p role="status" className="rounded-lg border border-rule bg-surface-raised p-sm text-body-sm text-ink-soft">
          Undo is unavailable because these bottles have been counted, moved, opened, or already reversed. {COUNTED_DELIVERY_WORDS}
        </p>
      ) : null}
      {undoPermissionBlocked ? (
        <p role="status" className="rounded-lg border border-rule bg-surface-raised p-sm text-body-sm text-ink-soft">
          Only someone who can correct receipts at this venue can undo this.
        </p>
      ) : null}
      {waiting && !pending ? (
        <p role="status" className="rounded-lg border border-rule bg-surface-raised p-sm text-body-sm text-ink-soft">
          Someone with receiving access confirms or rejects this. Ask an owner if it should be you.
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
          {pending ? <PressButton tone="primary" busy={busy} onClick={() => act("confirm")}>Confirm receipt</PressButton> : null}
          {pending ? <PressButton busy={busy} onClick={() => act("reject")}>Reject</PressButton> : null}
          {undoable ? <PressButton tone="danger" busy={busy} onClick={() => act("undo")}>Undo receipt</PressButton> : null}
        </div>
      ) : null}
      {notice ? (
        <div role="alert" className="flex flex-wrap items-center gap-sm rounded-lg border border-risk-ink/35 bg-risk-wash p-sm text-body-sm text-risk-ink">
          <p>{notice.text}</p>
          {notice.canCheck ? <PressButton size="sm" busy={checking} onClick={showLatest}>Show the latest</PressButton> : null}
        </div>
      ) : null}
    </article>
  );
}
