"use client";
import { useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { ProposalView } from "@/domains/agents";
import styles from "../service/pilot-flow.module.css";
import { loadCost, postDecision, type ActionOutcome, type VenueSelection } from "./today-api";

const STATUS_TEXT: Record<ProposalView["status"], string> = {
  pending: "Waiting for you", executed: "Received", rejected: "Rejected",
  failed: "Refused by stock", stale: "Out of date: the product or draft changed",
};

export function statusText(proposal: ProposalView): string {
  return proposal.undoState === "undone" ? "Undone" : STATUS_TEXT[proposal.status];
}

export function formatCost(cost: unknown): string | null {
  if (!cost || typeof cost !== "object") return null;
  const { costMinor, currency } = cost as { costMinor?: unknown; currency?: unknown };
  if (typeof costMinor !== "string" || typeof currency !== "string") return null;
  try {
    const format = new Intl.NumberFormat(undefined, { style: "currency", currency });
    const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
    return `${format.format(Number(costMinor) / 10 ** digits)} per package`;
  } catch {
    return null;
  }
}

type Props = { proposal: ProposalView; scope: VenueSelection; onChange: (proposal: ProposalView) => void };

/** One proposal and the decisions a person can take on it. */
export function ProposalCard({ proposal, scope, onChange }: Props) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [reason, setReason] = useState("");
  const [cost, setCost] = useState<string | null>(null);
  // Retained across retries: a repeated undo with this key replays, never doubles.
  const undoKey = useRef<string | null>(null);
  const { summary } = proposal;
  const pending = proposal.status === "pending";
  const undoable = proposal.status === "executed" && proposal.undoState === "not_undone";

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
    const answer = await loadCost(scope, proposal.id);
    setCost(answer ? formatCost(answer.cost) ?? "No cost on this proposal." : "Cost is not available to you.");
  }

  return (
    <article className={styles.card} data-proposal-id={proposal.id} aria-label={`Proposal ${summary.sourceRef ?? proposal.id}`}>
      <p className={styles.location}>{statusText(proposal)}</p>
      <h2 className="font-serif text-xl">Receive {summary.packageCount ?? "?"} {summary.packageCount === "1" ? "package" : "packages"}</h2>
      <p>Reference {summary.sourceRef ?? "not given"}. Proposed by the {proposal.agentRole} {proposal.proposer === "agent" ? "agent" : "person"}.</p>
      {proposal.failureCode ? <p role="status">Stock refused it: {proposal.failureCode}.</p> : null}
      {summary.hasCost && proposal.createdByMe ? (
        <p>{cost ?? <PressButton onClick={showCost}>Show cost</PressButton>}</p>
      ) : null}
      {pending || undoable ? (
        <label className="mt-sm flex flex-col gap-xs">
          <span>{pending ? "Reason, if you reject" : "Reason, if you undo"}</span>
          <input className="min-h-11 rounded-md border border-edge bg-surface px-sm" value={reason} maxLength={1000} onChange={(event) => setReason(event.target.value)} />
        </label>
      ) : null}
      <div className="mt-sm flex flex-wrap gap-sm">
        {pending ? <PressButton tone="primary" busy={busy} onClick={() => act("confirm")}>Confirm receipt</PressButton> : null}
        {pending ? <PressButton busy={busy} onClick={() => act("reject")}>Reject</PressButton> : null}
        {undoable ? <PressButton tone="danger" busy={busy} onClick={() => act("undo")}>Undo receipt</PressButton> : null}
      </div>
      {notice ? <p role="alert">{notice}</p> : null}
    </article>
  );
}
