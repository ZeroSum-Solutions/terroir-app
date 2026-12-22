"use client";

import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import {
  COUNT_PROPOSAL_KIND, countBasisItemSchema, proposalFailureMessage,
  type AnyProposalSummary, type AnyProposalView, type CountProposalView,
} from "@/domains/agents";
import {
  createAssistantUuid, decideProposal, loadProposalDetail,
  type AssistantScope, type ProposalDecisionAction,
} from "./assistant-api";
import styles from "./pilot-assistant.module.css";

type InlineProposal = AnyProposalView | AnyProposalSummary;
type CountBasisItem = CountProposalView["items"][number];

const STATUS_LABELS: Record<InlineProposal["status"], string> = {
  pending: "Waiting for confirmation",
  executed: "Confirmed",
  rejected: "Rejected",
  failed: "Not saved",
  stale: "Out of date",
};

function proposalStatusLabel(proposal: InlineProposal): string {
  if (proposal.undoState === "undone") return "Undone";
  if (proposal.status === "executed" && proposal.kind === COUNT_PROPOSAL_KIND) return "Count confirmed";
  if (proposal.status === "executed") return "Receipt confirmed";
  return STATUS_LABELS[proposal.status];
}

function proposalHeadline(proposal: InlineProposal): string {
  if (proposal.kind === COUNT_PROPOSAL_KIND) {
    const { itemCount, bottleCount, sealedCount } = proposal.summary;
    const parts = [bottleCount ? `${bottleCount} open ${bottleCount === 1 ? "bottle" : "bottles"}` : "", sealedCount ? `${sealedCount} sealed ${sealedCount === 1 ? "wine" : "wines"}` : ""].filter(Boolean);
    return `Save a count of ${parts.join(" and ") || `${itemCount} ${itemCount === 1 ? "item" : "items"}`}`;
  }
  const { producerName, wineName, packageCount, vintageKind, vintageYear } = proposal.summary;
  const title = [producerName, wineName].filter((part): part is string => Boolean(part)).join(" ") || "Wine receipt";
  const vintage = vintageKind === "year" && vintageYear !== null ? ` ${vintageYear}` : vintageKind === "non_vintage" ? " NV" : "";
  return `${packageCount ? `Receive ${packageCount} · ` : "Receive · "}${title}${vintage}`;
}

function proposalStatusTone(proposal: InlineProposal): "ready" | "hold" | "risk" | "neutral" {
  if (proposal.undoState === "undone") return "neutral";
  if (proposal.status === "executed") return "ready";
  if (proposal.status === "pending") return "hold";
  return proposal.status === "failed" || proposal.status === "stale" ? "risk" : "neutral";
}

function hasCountItems(proposal: InlineProposal): proposal is CountProposalView {
  return proposal.kind === COUNT_PROPOSAL_KIND
    && "items" in proposal
    && Array.isArray(proposal.items)
    && proposal.items.length > 0
    && proposal.items.every((item) => countBasisItemSchema.safeParse(item).success);
}

function formatCountQuantities(item: CountBasisItem): string {
  if (item.kind === "bottle") {
    const diff = item.countedRemainingMl - item.expectedRemainingMl;
    const delta = diff === 0 ? "no difference" : `${Math.abs(diff)} ml ${diff > 0 ? "more" : "less"}`;
    return `Records say ${item.expectedRemainingMl} ml, you counted ${item.countedRemainingMl} ml (${delta})`;
  }
  const diff = item.countedPackages - item.expectedPackages;
  const delta = diff === 0 ? "no difference" : `${Math.abs(diff)} ${diff > 0 ? "more" : "fewer"}`;
  return `Records say ${item.expectedPackages} sealed, you counted ${item.countedPackages} (${delta})`;
}

function formatReceivingMeta(proposal: Extract<InlineProposal, { kind: "receive.commit" | "receive.commit_prepared_cost" }>): string | null {
  const { volumeMl, packageKind, sourceRef } = proposal.summary;
  const format = volumeMl !== null ? `${volumeMl} ml${packageKind ? ` ${packageKind}` : ""}` : null;
  const parts = [format, sourceRef ? `Reference: ${sourceRef}` : null].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" · ") : null;
}

type Props = { proposal: InlineProposal; scope: AssistantScope; onUpdated: (proposal: AnyProposalView) => void };

export function AssistantProposalInline({ proposal, scope, onUpdated }: Props) {
  const [busyAction, setBusyAction] = useState<ProposalDecisionAction | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [loadedDetail, setLoadedDetail] = useState<{ forProposal: InlineProposal; detail: AnyProposalView } | null>(null);
  const [reason, setReason] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const undoKeyRef = useRef<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      controllerRef.current?.abort();
      controllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
  }, [proposal.id, scope.businessId, scope.venueId]);

  const current: InlineProposal = loadedDetail?.forProposal === proposal ? loadedDetail.detail : proposal;
  const isCount = current.kind === COUNT_PROPOSAL_KIND;
  const countItems = hasCountItems(current) ? current.items : null;
  const detailsReady = !isCount || countItems !== null;
  const pending = current.status === "pending";
  const canUndo = current.canUndo && current.status === "executed" && current.undoState === "not_undone";
  const receivingMeta = current.kind === COUNT_PROPOSAL_KIND ? null : formatReceivingMeta(current);

  async function handleLoadDetails() {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoadingDetail(true);
    setErrorMessage(null);
    try {
      const outcome = await loadProposalDetail({ scope, proposalId: current.id, signal: controller.signal });
      if (!mountedRef.current || controller.signal.aborted) return;
      setLoadingDetail(false);
      if (outcome.kind !== "ok") return setErrorMessage(outcome.message);
      if (outcome.data.proposal.id !== current.id) return setErrorMessage("The details that loaded were for something else. Try again.");
      setLoadedDetail({ forProposal: proposal, detail: outcome.data.proposal });
    } catch {
      if (mountedRef.current && controllerRef.current === controller) setLoadingDetail(false);
    }
  }

  async function handleAction(action: ProposalDecisionAction) {
    if (action === "confirm" && !detailsReady) return;
    if (action === "undo") undoKeyRef.current ??= createAssistantUuid();
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoadingDetail(false);
    setBusyAction(action);
    setErrorMessage(null);
    try {
      const outcome = await decideProposal({
        scope,
        proposalId: current.id,
        digest: current.digest,
        action,
        reason: reason.trim() || undefined,
        undoKey: action === "undo" ? (undoKeyRef.current ?? undefined) : undefined,
        signal: controller.signal,
      });
      if (!mountedRef.current || controller.signal.aborted) return;
      setBusyAction(null);
      if (outcome.kind === "ok") {
        setReason("");
        onUpdated(outcome.data.proposal);
        return;
      }
      setErrorMessage(outcome.message);
    } catch {
      if (mountedRef.current && controllerRef.current === controller) setBusyAction(null);
    }
  }

  return (
    <section
      className={styles.proposalCard}
      aria-label={proposalHeadline(current)}
      data-proposal-id={current.id}
      data-proposal-status={current.undoState === "undone" ? "undone" : current.status}
    >
      <div className={styles.proposalHead}>
        <span className={styles.statusChip} data-tone={proposalStatusTone(current)}>
          {proposalStatusLabel(current)}
        </span>
        {current.summary.venueName ? <span className={styles.proposalVenuePill}>{current.summary.venueName}</span> : null}
      </div>

      <p className={styles.proposalTitle}>{proposalHeadline(current)}</p>
      {receivingMeta ? <p className={styles.proposalMeta}>{receivingMeta}</p> : null}

      {isCount ? (
        countItems ? (
          <ul className={styles.countItemList} aria-label="Counted items">
            {countItems.map((item) => {
              const key = item.kind === "bottle" ? `b:${item.bottleId}` : `s:${item.lotId}:${item.custodyLocationId}`;
              const wine = item.wineName?.trim() || "Unknown wine";
              const place = item.locationLabel?.trim() || "Place not named";
              const tag = item.kind === "bottle" ? "open bottle" : "sealed bottles";
              return (
                <li key={key} className={styles.countItem}>
                  <div className={styles.countItemHead}>
                    <span className={styles.countItemWine}>{wine}</span>
                    <span className={styles.countItemPlace}>{place} · {tag}</span>
                  </div>
                  <p className={styles.countItemQty}>{formatCountQuantities(item)}</p>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className={styles.countReviewBox}>
            <p className={styles.proposalMeta}>Check the wines, places and amounts before you confirm.</p>
            <PressButton tone="secondary" className={styles.glassActionBtn} busy={loadingDetail} disabled={busyAction !== null || loadingDetail} onClick={() => void handleLoadDetails()}>
              Check the amounts
            </PressButton>
          </div>
        )
      ) : null}

      {current.failureCode ? (
        <p className={styles.proposalMeta} role="status">{proposalFailureMessage(current.failureCode)}</p>
      ) : null}

      {pending || canUndo ? (
        <label className={styles.reasonField}>
          <span className={styles.reasonLabel}>{pending ? "Note if you reject it (optional)" : "Note if you undo it (optional)"}</span>
          <input
            type="text"
            className={styles.reasonInput}
            value={reason}
            maxLength={1000}
            placeholder={pending ? "Why reject it?" : "Why undo it?"}
            onChange={(event) => setReason(event.target.value)}
            disabled={busyAction !== null}
          />
        </label>
      ) : null}

      {pending || canUndo ? (
        <div className={styles.proposalActions}>
          {pending ? (
            <>
              <PressButton tone="primary" className={styles.merlotActionBtn} busy={busyAction === "confirm"} disabled={busyAction !== null || !detailsReady} onClick={() => void handleAction("confirm")}>
                Confirm
              </PressButton>
              <PressButton tone="secondary" className={styles.glassActionBtn} busy={busyAction === "reject"} disabled={busyAction !== null} onClick={() => void handleAction("reject")}>
                Reject
              </PressButton>
            </>
          ) : null}
          {canUndo ? (
            <PressButton tone="danger" className={styles.compactActionBtn} busy={busyAction === "undo"} disabled={busyAction !== null} onClick={() => void handleAction("undo")}>
              Undo
            </PressButton>
          ) : null}
        </div>
      ) : null}

      {errorMessage ? <p className={styles.inlineError} role="alert">{errorMessage}</p> : null}
    </section>
  );
}
