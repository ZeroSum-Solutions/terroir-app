"use client";
import { packageWord } from "@/lib/pilot/package-words";
import { useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { VenueCurrencyNote } from "@/components/pilot-assistant/venue-currency-note";
import { proposalFailureMessage, type ProposalView } from "@/domains/agents";
import { formatReceiptCost, receiptCostSchema } from "@/domains/pilot/receiving/cost";
import { loadCost, postDecision, type ActionOutcome, type VenueSelection } from "./today-api";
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
type Props = { proposal: ProposalView; scope: VenueSelection; onChange: (proposal: ProposalView) => void; canDecide?: boolean };

/** One proposal and the decisions a person can take on it. */
export function ProposalCard({ proposal, scope, onChange, canDecide = true }: Props) {
  const [busy, setBusy] = useState(false);
  const [loadingCost, setLoadingCost] = useState(false);
  const [notice, setNotice] = useState("");
  const [reason, setReason] = useState("");
  const [cost, setCost] = useState<string | null>(null);
  const [costFailed, setCostFailed] = useState(false);
  // Retained across retries: a repeated undo with this key replays, never doubles.
  const undoKey = useRef<string | null>(null);
  const { summary } = proposal;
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

  async function act(action: "confirm" | "reject" | "undo") {
    if (action !== "confirm" && reason.trim() === "") { setNotice("Add a short reason first."); return; }
    if (action === "undo") undoKey.current ??= crypto.randomUUID();
    const body: Record<string, string> = { proposalId: proposal.id, digest: proposal.digest };
    if (action !== "confirm") body.reason = reason.trim();
    if (action === "undo" && undoKey.current) body.undoKey = undoKey.current;
    setBusy(true); setNotice("");
    const outcome: ActionOutcome = await postDecision(action, scope, body);
    setBusy(false);
    if (outcome.kind === "done") { setReason(""); onChange(outcome.proposal); return; }
    setNotice(outcome.kind === "refused" ? outcome.message : "Not saved. Retry: the same request is sent again.");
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
      <VenueCurrencyNote failureCode={proposal.failureCode} scope={scope} className="text-body-sm text-ink" />
      {summary.hasCost && proposal.createdByMe ? (
        <div className="flex flex-wrap items-center gap-sm text-body-sm text-ink">
          {cost ?? <PressButton size="sm" busy={loadingCost} onClick={showCost}>Show cost</PressButton>}
          {costFailed ? <p role="alert">The cost couldn’t load. Try again.</p> : null}
        </div>
      ) : null}
      {undoStockBlocked ? (
        <p role="status" className="rounded-lg border border-rule bg-surface-raised p-sm text-body-sm text-ink-soft">
          Undo is unavailable because these bottles have moved, been opened, or already been reversed.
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
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
      ) : null}
      {pending || undoable ? (
        <div className="flex flex-wrap gap-sm pt-2xs">
          {pending ? <PressButton tone="primary" busy={busy} onClick={() => act("confirm")}>Confirm receipt</PressButton> : null}
          {pending ? <PressButton busy={busy} onClick={() => act("reject")}>Reject</PressButton> : null}
          {undoable ? <PressButton tone="danger" busy={busy} onClick={() => act("undo")}>Undo receipt</PressButton> : null}
        </div>
      ) : null}
      {notice ? (
        <p role="alert" className="rounded-lg border border-risk-ink/35 bg-risk-wash p-sm text-body-sm text-risk-ink">
          {notice}
        </p>
      ) : null}
    </article>
  );
}
