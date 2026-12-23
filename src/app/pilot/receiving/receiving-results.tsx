"use client";
import { packageWord } from "@/lib/pilot/package-words";
import styles from "../service/pilot-flow.module.css";

import type { FormEvent, RefObject } from "react";
import { receiptSubmissionSchema } from "@/domains/pilot/receiving/review-draft";
import { PressButton } from "@/components/terroir-ui/press-button";
import { DeliveryRowReview } from "./delivery-row-review";
import { OpenCost, ReceivingCostReview, ReceivingCostAcknowledgement } from "./receiving-cost-review";
import { INPUT, PANEL, PRIMARY } from "./receiving-styles";
import { canChoose, isListedTwice, isTruncatedLookup, LISTED_TWICE, type LookupCandidateView, type PilotScopeView } from "./receiving-api";
import type { useReceiving } from "./use-receiving";

type Receiving = ReturnType<typeof useReceiving>;

export function vintageLabel(candidate: LookupCandidateView): string {
  if (candidate.vintageKind === "non_vintage") return "Non-vintage";
  if (candidate.vintageKind === "unknown") return "Vintage not given";
  return candidate.vintageYear?.toString() ?? "Vintage not given";
}

function plural(kind: string, count: number): string {
  const word = kind.trim() || "package";
  return count === 1 || word.endsWith("s") ? word : `${word}s`;
}

function CandidateLine({ candidate }: { candidate: LookupCandidateView }) {
  return (
    <>
      <p className="break-words text-caption font-medium uppercase tracking-wide text-grey">{candidate.producerName}</p>
      <p className={`mt-xs break-words ${styles.wineTitle}`}>{candidate.wineName}</p>
      <p className="mt-2xs text-body-sm text-grey">
        {vintageLabel(candidate)} · {candidate.packageKind} · {candidate.volumeMl} ml
      </p>
    </>
  );
}

/** A saved receipt that never got an answer: its sent details, locked until it is retried. */
export function PendingReceipt({ pending, venueName }: { pending: NonNullable<Receiving["pending"]>; venueName: string }) {
  const count = pending.submission.packageCount;
  return (
    <section aria-label="Receipt waiting to be sent again" className={PANEL}>
      <p className="break-words text-control font-medium">{pending.candidate.producerName} {pending.candidate.wineName}</p>
      <p className="mt-xs break-words text-control">
        {count} {packageWord(pending.candidate.packageKind, count)} of {pending.submission.packageVolumeMl} ml into {venueName}
      </p>
      <p className="mt-xs break-words text-control">Invoice or note {pending.submission.sourceRef}</p>
      <p className="mt-xs text-control text-grey">These details stay locked until the save is confirmed.</p>
    </section>
  );
}

type MatchesProps = {
  lookup: Extract<NonNullable<Receiving["lookup"]>, { kind: "ambiguous" }>;
  disabled: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onChoose: (candidate: LookupCandidateView) => void;
};

export function MatchList({ lookup, disabled, headingRef, onChoose }: MatchesProps) {
  const truncated = isTruncatedLookup(lookup);
  const single = lookup.reason === "no_exact_identity" && lookup.candidates.length === 1 && !truncated;
  const duplicate = lookup.reason === "duplicate_identity";
  const message = single ? "1 wine matches this search. Check the producer, vintage and size before you choose it."
    : truncated ? `${lookup.totalCandidates ?? "Many"} wines match; the first ${lookup.candidates.length} are shown. Add the producer, vintage or size to narrow the search.`
    : duplicate ? `${lookup.candidates.length} catalog entries are the same wine, so none can be chosen here. Ask an owner to merge them before receiving it.`
    : `${lookup.candidates.length} wines match. ${lookup.candidates.some((candidate) => canChoose(lookup, candidate)) ? "Choose the one that arrived, or narrow the search." : "None of them can be chosen here."}`;
  return (
    <section className={PANEL} aria-labelledby="receiving-ambiguous-heading">
      <h2 className="focus-ring font-serif text-heading-sm" id="receiving-ambiguous-heading" ref={headingRef} tabIndex={-1}>
        {single ? "Is this the wine?" : "Which wine arrived?"}
      </h2>
      <p className="mt-xs text-body text-grey" role="alert">{message}</p>
      <ul aria-label="Matching wines" className="mt-md grid gap-sm sm:grid-cols-2">
        {lookup.candidates.map((candidate) => (
          <li className="min-w-0 rounded-card border border-rule bg-surface p-md" data-pilot-receiving-candidate key={candidate.approvalId}>
            <CandidateLine candidate={candidate} />
            {!duplicate && isListedTwice(lookup, candidate) ? <p className="mt-sm text-body-sm text-ink-soft">{LISTED_TWICE}</p> : null}
            {canChoose(lookup, candidate) ? (
              <PressButton className="mt-sm" data-pilot-receiving-choose={candidate.packageId} disabled={disabled} onClick={() => onChoose(candidate)}>
                Choose this wine
              </PressButton>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

type AttemptProps = {
  receiving: Receiving;
  scope: PilotScopeView;
  rowLocked: boolean;
  ended?: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onConfirm: (event: FormEvent<HTMLFormElement>) => void;
};

/** The quantity, the reference and the save: the receipt itself.
    With `ended` (receiving access gone) it only recovers: nothing new can be entered or saved. */
export function ReceiptForm({ receiving, scope, rowLocked, ended = false, headingRef, onConfirm }: AttemptProps) {
  const { attempt, packageCount, setPackageCount, sourceRef, setSourceRef, cost, delivery, busy, pending, recoveryBlocked } = receiving;
  // Dropping a cost that was never sent stays possible while it isn't kept, or once access ended: the page can't be left with it.
  const canDrop = !busy && !delivery.blocked;
  if (!attempt || cost.stray) return <OpenCost cost={cost} canDiscard={canDrop} alone />;
  const kind = attempt.candidate.packageKind;
  const fieldLocked = pending !== null || recoveryBlocked || rowLocked || ended;
  // A save that broke off before the ledger was asked leaves the row frozen for a cost that is still open: that cost can be checked again.
  const ownCost = cost.record?.state === "draft" && delivery.row?.costRecordId === cost.record.id;
  const costLocked = pending !== null || recoveryBlocked || rowLocked && !ownCost || ended;
  const canSend = !ended || pending !== null || rowLocked;
  const label = busy ? "Saving…" : pending ? "Retry saved receipt" : packageCount === "0" ? "Keep the row: none accepted"
    : delivery.row?.status === "prepared" ? "Send the saved receipt again" : "Save to stock";
  return (
    <section className={PANEL} aria-labelledby="receiving-confirm-heading">
      <h2 className="focus-ring font-serif text-heading-sm" id="receiving-confirm-heading" ref={headingRef} tabIndex={-1}>
        Check and save
      </h2>
      <div className="mt-md rounded-card border border-rule bg-surface p-md">
        <CandidateLine candidate={attempt.candidate} />
      </div>
      <form className="mt-lg space-y-md" onSubmit={onConfirm}>
        <label className="block text-control font-medium" htmlFor="receiving-count">
          How many {plural(kind, 2)} you’re accepting
          <input className={INPUT} id="receiving-count" inputMode="numeric" disabled={fieldLocked} maxLength={10} name="packageCount"
            onChange={(event) => setPackageCount(event.target.value)} type="text" value={packageCount} />
        </label>
        <p className="break-words text-body-sm text-grey">
          Each {plural(kind, 1)} is {attempt.candidate.volumeMl} ml. They go into stock at {scope.venueName}.
        </p>
        <label className="block text-control font-medium" htmlFor="receiving-source">
          Invoice or delivery note number
          <input className={INPUT} id="receiving-source" name="sourceRef" maxLength={400} disabled={fieldLocked}
            onChange={(event) => setSourceRef(event.target.value)} value={sourceRef} />
        </label>
        <DeliveryRowReview delivery={delivery} disabled={busy || fieldLocked} />
        <ReceivingCostReview cost={cost} canDiscard={!busy && (!recoveryBlocked || cost.blocked)} canDrop={canDrop} disabled={busy || costLocked} />
        {packageCount === "0" && cost.draft ? <p className="text-body-sm text-grey">Keeping a row with none accepted drops its unsent cost. The cost already saved stays on the server.</p> : null}
        {canSend ? <button aria-busy={busy} className={`${PRIMARY} w-full sm:w-auto`} data-pilot-receiving-confirm
          disabled={busy || recoveryBlocked || Boolean(packageCount !== "0" && cost.draft && !cost.draft.costConfirmed) || Boolean(!pending && (!delivery.row || delivery.row.confirmedRevision !== delivery.row.revision))}
          type="submit">
          {label}
        </button> : null}
      </form>
    </section>
  );
}

export function RecordedReceipt({ receiving, scope, headingRef, onAnother }: { receiving: Receiving; scope: PilotScopeView; headingRef: RefObject<HTMLHeadingElement | null>; onAnother: () => void }) {
  const { recorded, cost } = receiving;
  if (!recorded) return null;
  const added = receiptSubmissionSchema.parse(JSON.parse(recorded.canonicalSubmission));
  return (
    <section className={PANEL} data-pilot-receiving-recorded aria-labelledby="receiving-recorded-heading">
      <h2 className="focus-ring font-serif text-heading-sm" id="receiving-recorded-heading" ref={headingRef} tabIndex={-1}>Saved to stock</h2>
      <p className="mt-xs break-words text-body text-grey">
        {added.packageCount} × {added.packageVolumeMl} ml added to stock at {scope.venueName}.
      </p>
      <p className="mt-xs break-words text-body text-grey">
        Someone with Service access sets them up on Service before they can be poured or counted.
      </p>
      {cost.canExposePrivate ? <ReceivingCostAcknowledgement canonical={recorded.canonicalSubmission} /> : null}
      <PressButton className="mt-md" disabled={receiving.recoveryBlocked} onClick={onAnother}>Receive another wine</PressButton>
    </section>
  );
}
