"use client";
import styles from "../service/pilot-flow.module.css";

import Link from "next/link";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { PressButton } from "@/components/terroir-ui/press-button";
import { DeliveryRowReview } from "./delivery-row-review";
import { CsvReview } from "./csv-review";
import { ReceiptHistory } from "./receipt-history";
import { receivingScopeQuery } from "./history-api";
import { useEffect, useRef } from "react";

import { ReceivingCostReview, ReceivingCostAcknowledgement } from "./receiving-cost-review";
import { useReceiving } from "./use-receiving";
import {
  ContextChoicePanel,
  DeniedPanel,
  SignedOutPanel,
  UnavailablePanel,
} from "./receiving-states";
import { INPUT, PANEL, PRIMARY } from "./receiving-styles";
import { isTruncatedLookup, type LookupCandidateView } from "./receiving-api";

/**
 * Reviewed receiving: ambiguous catalog rows require an explicit approved package selection.
 *
 * Search the approved catalog, confirm ONE unambiguous product, review the
 * quantity, and commit. Duplicate canonical identities remain unconfirmable;
 * distinct approved packages require an explicit operator choice.
 *
 * The idempotency key belongs to the ATTEMPT, not to the click. It is minted
 * when a search resolves to one product and kept in state, so retrying after a
 * failure sends the same key — the ledger recognises the retry and does not
 * duplicate stock — while a new search mints a new one.
 */

function vintageLabel(candidate: LookupCandidateView): string {
  if (candidate.vintageKind === "non_vintage") return "Non-vintage";
  if (candidate.vintageKind === "unknown") return "Vintage not specified";
  return candidate.vintageYear?.toString() ?? "Vintage not specified";
}

function CandidateLine({ candidate }: { candidate: LookupCandidateView }) {
  return (
    <>
      <p className="text-caption font-medium uppercase tracking-wide text-grey">
        {candidate.producerName}
      </p>
      <p className={`mt-xs ${styles.wineTitle}`}>{candidate.wineName}</p>
      <p className="mt-2xs text-body-sm text-grey">
        {vintageLabel(candidate)} · {candidate.packageKind} · {candidate.volumeMl} ml
      </p>
    </>
  );
}

type ReceivingProps = { initialScope?: { businessId: string; venueId: string } };

export function ReceivingClient({ initialScope }: ReceivingProps = {}) {
  const identity = initialScope ? `${initialScope.businessId}:${initialScope.venueId}` : "unselected";
  return <ReceivingSession key={identity} initialScope={initialScope} />;
}

function ReceivingSession({ initialScope }: ReceivingProps) {
  const {
    context, query, setQuery, lookup, attempt, packageCount, setPackageCount, sourceRef, setSourceRef,
    cost, delivery, notice, recorded, busy, pending, recoveryBlocked, interacted, selectingKey, selectContext,
    reloadContext, retryCheckingAccess, accessSuspended, search, confirm, chooseCandidate, receiveAnother,
  } = useReceiving(initialScope);
  const resultHeadingRef = useRef<HTMLHeadingElement>(null);
  const resultKey = recorded ? "recorded" : attempt ? "attempt" : lookup?.kind === "ambiguous" ? "ambiguous" : null;
  const truncatedLookup = isTruncatedLookup(lookup);
  const singleNonexactCandidate = lookup?.kind === "ambiguous" && lookup.reason === "no_exact_identity" && lookup.candidates.length === 1 && !truncatedLookup;
  useEffect(() => { if (resultKey) resultHeadingRef.current?.focus(); }, [resultKey]);

  if (accessSuspended) return <section aria-label="Checking retained receiving access" className={PANEL}>
    <p role="status" className="text-body text-grey">{context.kind === "loading" ? "Checking pilot access…" : "Access checking is unavailable. Your latest review remains hidden in memory."}</p>
    {context.kind !== "loading" && <PressButton onClick={() => void retryCheckingAccess()}>Retry checking access</PressButton>}
  </section>;
  if (context.kind === "loading") {
    return <p role="status" className="text-body text-grey">Checking pilot access…</p>;
  }

  if (context.kind === "signed-out") return <SignedOutPanel shouldFocus={interacted} />;
  if (context.kind === "denied") return <DeniedPanel shouldFocus={interacted} />;
  if (context.kind === "unavailable") {
    return (
      <UnavailablePanel
        onRetry={() => void reloadContext()}
        shouldFocus={interacted}
      />
    );
  }
  if (context.kind === "context-required") {
    return (
      <ContextChoicePanel
        contexts={context.contexts}
        onSelect={(option) => void selectContext(option)}
        selectingKey={selectingKey}
        shouldFocus={interacted}
      />
    );
  }

  return (
    <div className="space-y-lg">
      <section className={`${PANEL} flex flex-col gap-md sm:flex-row sm:items-center sm:justify-between`}>
        <div>
          <p className="text-caption font-medium uppercase tracking-wide text-grey">
            Receiving into
          </p>
          <h2 className="mt-2xs font-serif text-heading-sm">{context.scope.venueName}</h2>
          <p className="mt-2xs text-body-sm text-grey">{context.scope.businessName}</p>
        </div>
        <PressButton disabled={busy || cost.retentionUncertain || cost.outstanding > 0 || cost.phase !== "idle" || Boolean(delivery.blocked && delivery.draft)} onClick={() => void reloadContext()}>Reload receiving access</PressButton>
      </section>

      <Link href={`/pilot/service${receivingScopeQuery(context.scope)}`} onClick={(event) => { if (!requestWorkspaceNavigation(`/pilot/service${receivingScopeQuery(context.scope)}`)) event.preventDefault(); }} className="inline-flex min-h-11 items-center text-control underline focus-ring">Go to service and physical stock</Link>
      <div className={styles.csvReview}><CsvReview delivery={delivery} onClear={receiveAnother} canClose={() => cost.canLeave() && delivery.canLeave()} guarded={cost.retentionUncertain || cost.outstanding > 0 || cost.phase !== "idle" || Boolean(delivery.blocked && delivery.draft)} locked={busy || recoveryBlocked || Boolean(cost.draft)} /></div>
      <form className={`${styles.receiptForm} space-y-md`} onSubmit={search}>
        <label className="block text-control font-medium" htmlFor="receiving-query">
          Find an approved product
          <input
            className={INPUT}
            disabled={busy || pending !== null || recoveryBlocked || Boolean(delivery.row && delivery.row.status !== "review")}
            maxLength={200}
            id="receiving-query"
            name="q"
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Producer, wine, vintage, size"
            value={query}
          />
        </label>
        <button aria-busy={busy} className={PRIMARY} data-pilot-receiving-search disabled={busy || pending !== null || recoveryBlocked || Boolean(delivery.row && delivery.row.status !== "review")} type="submit">
          {busy ? "Working…" : "Search"}
        </button>
      </form>

      {notice ? (
        <p className="text-body-sm text-risk-ink" data-pilot-receiving-notice role="alert">
          {notice}
        </p>
      ) : null}

      {pending || recoveryBlocked ? (
        <p role="status" className="text-body-sm text-grey">
          {recoveryBlocked ? "A saved receipt cannot be verified in this browser. Resolve it before receiving more stock."
            : "This receipt is awaiting confirmation. Retry its saved details before starting another receipt."}
        </p>
      ) : null}

      {pending ? <section aria-label="Retained receipt attempt" className={PANEL}><p className="break-all text-control">Operation {pending.submission.operationKey} · {context.scope.venueName}</p><p className="mt-xs text-control">{pending.candidate.producerName} {pending.candidate.wineName} · {pending.submission.packageCount} {pending.submission.packageCount === 1 ? "package" : "packages"} of {pending.submission.packageVolumeMl} ml</p><p className="mt-xs break-words text-control">Delivery reference {pending.submission.sourceRef}</p><p className="mt-xs text-control text-grey">These sent details stay locked until the receipt is confirmed.</p></section> : null}
      {lookup?.kind === "ambiguous" ? (
        <section className={PANEL} aria-labelledby="receiving-ambiguous-heading">
          <h2 className="focus-ring font-serif text-heading-sm" id="receiving-ambiguous-heading" ref={resultHeadingRef} tabIndex={-1}>
            {singleNonexactCandidate ? "Review the approved package" : "More than one approved product matches"}
          </h2>
          <p className="mt-xs text-body text-grey" role="alert">
            {singleNonexactCandidate ? "1 approved product matches this search. Review its identity and package before receiving."
              : truncatedLookup ? `${lookup.totalCandidates ?? "Many"} approved products match, showing the first ${lookup.candidates.length}. Narrow the search (add the producer, wine, vintage or volume); package review stays off until the list is complete. Duplicate canonical identities must be resolved before receiving.`
              : `${lookup.candidates.length} approved products match. Review an approved package explicitly, or narrow the search. Duplicate canonical identities must be resolved before receiving.`}
          </p>
          <ul aria-label="Matching products" className="mt-md grid gap-sm sm:grid-cols-2">
            {lookup.candidates.map((candidate) => (
              <li className="rounded-card border border-rule bg-surface p-md" data-pilot-receiving-candidate key={candidate.approvalId}>
                <CandidateLine candidate={candidate} />
                {lookup.reason === "no_exact_identity" && !truncatedLookup ? <PressButton className="mt-sm" disabled={busy || pending !== null || recoveryBlocked || Boolean(delivery.row && delivery.row.status !== "review")} onClick={() => chooseCandidate(candidate)}>Review this approved package {candidate.packageId}</PressButton> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {lookup?.kind === "not_found" ? (
        <p className="text-body text-grey" role="status">
          No approved product matches that search in this venue.
        </p>
      ) : null}

      {attempt ? (
        <section className={PANEL} aria-labelledby="receiving-confirm-heading">
          <h2 className="focus-ring font-serif text-heading-sm" id="receiving-confirm-heading" ref={resultHeadingRef} tabIndex={-1}>
            Review and confirm
          </h2>
          <div className="mt-md rounded-card border border-rule bg-surface p-md">
            <CandidateLine candidate={attempt.candidate} />
          </div>
          <form className="mt-lg space-y-md" onSubmit={confirm}>
            <label className="block text-control font-medium" htmlFor="receiving-count">
              Accepted packages
              <input
                className={INPUT}
                id="receiving-count"
                inputMode="numeric"
                disabled={pending !== null || recoveryBlocked || Boolean(delivery.row && delivery.row.status !== "review")}
                maxLength={10}
                name="packageCount"
                onChange={(event) => setPackageCount(event.target.value)}
                type="text"
                value={packageCount}
              />
            </label>
            <p className="text-body-sm text-grey">
              Each package is {attempt.candidate.volumeMl} ml, as approved.
            </p>
            <label className="block text-control font-medium" htmlFor="receiving-source">
              Delivery reference
              <input
                className={INPUT}
                id="receiving-source"
                name="sourceRef"
                maxLength={400}
                disabled={pending !== null || recoveryBlocked || Boolean(delivery.row && delivery.row.status !== "review")}
                onChange={(event) => setSourceRef(event.target.value)}
                value={sourceRef}
              />
            </label>
            <DeliveryRowReview delivery={delivery} disabled={busy || pending !== null || recoveryBlocked || Boolean(delivery.row && delivery.row.status !== "review")} />
            <ReceivingCostReview cost={cost} canDiscard={!busy && !recoveryBlocked} disabled={busy || pending !== null || recoveryBlocked || Boolean(delivery.row && delivery.row.status !== "review")} />
            {packageCount === "0" && cost.draft ? <p className="text-body-sm text-grey">Retaining this zero row abandons its unsubmitted private cost review. The private record stays on the server.</p> : null}
            <button aria-busy={busy} className={PRIMARY} data-pilot-receiving-confirm disabled={busy || recoveryBlocked || Boolean(packageCount !== "0" && cost.draft && !cost.draft.costConfirmed) || Boolean(!pending && (!delivery.row || delivery.row.confirmedRevision !== delivery.row.revision))} type="submit">
              {busy ? "Recording…" : pending ? "Retry saved receipt" : packageCount === "0" ? "Retain zero accepted · no receipt" : delivery.row?.status === "prepared" ? "Resume saved delivery request" : "Confirm receipt"}
            </button>
          </form>
        </section>
      ) : null}

      {recorded ? (
        <section className={PANEL} data-pilot-receiving-recorded aria-labelledby="receiving-recorded-heading">
          <h2 className="focus-ring font-serif text-heading-sm" id="receiving-recorded-heading" ref={resultHeadingRef} tabIndex={-1}>Recorded</h2>
          <p className="mt-xs text-body text-grey">
            {recorded.balance
              ? `${recorded.balance.packageCount} ${recorded.balance.packageCount === 1 ? "package" : "packages"} of ${recorded.balance.packageVolumeMl} ml ${recorded.balance.packageCount === 1 ? "is" : "are"} now in this venue's cellar.`
              : "The receipt is recorded. Its balance is not readable from here yet."}
          </p>
          {cost.canExposePrivate ? <ReceivingCostAcknowledgement canonical={recorded.canonicalSubmission} /> : null}
          <p className="mt-xs break-all text-body-sm text-grey">Receipt {recorded.receipt.receiptId}</p>
          <PressButton className="mt-md" onClick={() => { receiveAnother(); document.getElementById("receiving-query")?.focus(); }}>Receive another</PressButton>
        </section>
      ) : null}
      <ReceiptHistory scope={context.scope} candidate={attempt?.candidate ?? null} />
    </div>
  );
}
