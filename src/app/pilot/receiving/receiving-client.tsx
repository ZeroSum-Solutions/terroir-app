"use client";
import styles from "../service/pilot-flow.module.css";

import { useEffect, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { CsvReview } from "./csv-review";
import { ListKeptElsewhere } from "./kept-elsewhere";
import { isWaiting } from "./delivery-list/save-run";
import { useAnswerGuard } from "../setup/setup-api";
import { forgetSearchTyping, MissingFromSearch } from "./missing-wine/missing-from-search";
import { ReceiptHistory } from "./receipt-history";
import { unsavedCorrection } from "./history/unsaved-correction";
import { isNote } from "./receiving-notes";
import { useReceiving } from "./use-receiving";
import { useReceiveAccess } from "./receive-access";
import { ContextChoicePanel, DeniedPanel, NoReceivePanel, SignedOutPanel, UnavailablePanel } from "./receiving-states";
import { MatchList, PendingReceipt, ReceiptForm, RecordedReceipt } from "./receiving-results";
import { INPUT, PANEL, PRIMARY, SECONDARY } from "./receiving-styles";

/**
 * Receiving, job first: find the wine that arrived, say how many, save. The
 * delivery list (pasted CSV) is the second path and receipt history with
 * corrections the third.
 *
 * Reviewed receiving: ambiguous catalog rows require an explicit package
 * choice; duplicate catalog identities stay unconfirmable.
 *
 * The idempotency key belongs to the ATTEMPT, not to the click. It is minted
 * when a search resolves to one product and kept in state, so retrying after a
 * failure sends the same key — the ledger recognises the retry and does not
 * duplicate stock — while a new search mints a new one.
 */

type ReceivingProps = { initialScope?: { businessId: string; venueId: string } };

export function ReceivingClient({ initialScope }: ReceivingProps = {}) {
  const identity = initialScope ? `${initialScope.businessId}:${initialScope.venueId}` : "unselected";
  return <ReceivingSession key={identity} initialScope={initialScope} />;
}

function ReceivingSession({ initialScope }: ReceivingProps) {
  const receiving = useReceiving(initialScope);
  const {
    context, query, setQuery, lookup, attempt, cost, delivery, notice, recorded, busy, pending, recoveryBlocked, interacted, selectingKey,
    selectContext, reloadContext, retryCheckingAccess, accessSuspended, search, confirm, chooseCandidate, receiveAnother, listSave, saveList, reopenListRow, resetListSave, costOpen, clearedList, stockChanges, resolveList, startNewDelivery,
  } = receiving;
  const guard = useAnswerGuard();
  const [unsaved] = useState(unsavedCorrection);
  const access = useReceiveAccess(context.kind === "ready" && !accessSuspended ? context.scope : null);
  const resultHeadingRef = useRef<HTMLHeadingElement>(null);
  // While the list saves, and while it waits to send a row again, the person is working in the list: the form must not pull focus away.
  const savingList = listSave?.running === true, inList = savingList || pending !== null && listSave !== null;
  const resultKey = inList ? null : recorded ? "recorded" : attempt ? "attempt" : lookup?.kind === "ambiguous" ? "ambiguous" : null;
  useEffect(() => { if (resultKey) resultHeadingRef.current?.focus(); }, [resultKey]);

  useRetryOnReconnect(context.kind === "unavailable" && !accessSuspended, () => void reloadContext());

  if (accessSuspended) return <section aria-label="Checking receiving access" className={PANEL}>
    <p role="status" className="text-body text-grey">{context.kind === "loading" ? "Checking your access…" : "Your access can’t be checked right now. Your latest entries are kept on this screen."}</p>
    {context.kind !== "loading" && <PressButton className="mt-md" onClick={() => void retryCheckingAccess()}>Retry checking access</PressButton>}
  </section>;
  if (context.kind === "loading") return <p role="status" className="min-h-12 text-body text-grey">Checking your access…</p>;
  if (context.kind === "signed-out") return <SignedOutPanel shouldFocus={interacted} />;
  if (context.kind === "denied") return <DeniedPanel shouldFocus={interacted} />;
  if (context.kind === "unavailable") return <UnavailablePanel onRetry={() => void reloadContext()} shouldFocus={interacted} />;
  if (context.kind === "context-required") {
    return <ContextChoicePanel contexts={context.contexts} onSelect={(option) => void selectContext(option)} selectingKey={selectingKey} shouldFocus={interacted} />;
  }

  const scope = context.scope;
  const rowLocked = Boolean(delivery.row && delivery.row.status !== "review");
  const denied = access.kind === "known" && !access.canReceive;
  // A kept receipt with no waiting row in the list goes first: the browser keeps one copy, so another row could not be sent.
  const strayCopy = pending !== null && !costOpen && !delivery.draft?.rows.some(isWaiting);
  const listLocked = busy || recoveryBlocked || denied || strayCopy || Boolean(cost.draft);
  const searchLocked = busy || pending !== null || recoveryBlocked || rowLocked || denied;
  const listGuarded = cost.retentionUncertain || cost.outstanding > 0 || cost.phase !== "idle" || Boolean(delivery.blocked && delivery.draft);
  // A price nobody ticked yet is only on this page. It holds the page, but not the delivery list: closing that loses nothing.
  const guarded = listGuarded || cost.unsaved;
  const asksWhich = Boolean(delivery.other || cost.conflict);
  // A save without an answer, or work this browser could not keep, stays reachable whatever the access says.
  const unanswered = pending !== null || recoveryBlocked || guarded || cost.boundPending
    || Boolean(delivery.draft?.rows.some((row) => row.status === "prepared" || row.status === "legacy_pending"));
  const retainedWork = pending !== null || recoveryBlocked || Boolean(delivery.draft?.rows.length) || Boolean(cost.draft) || cost.outstanding > 0 || cost.retentionUncertain;
  const history = <ReceiptHistory scope={scope} candidate={attempt?.candidate ?? null} saved={stockChanges} unsaved={unsaved} />;

  if (access.kind === "checking" && !retainedWork) return <p role="status" className="min-h-12 text-body text-grey">Checking your access…</p>;
  if (denied && !unanswered) {
    return <NoReceivePanel scope={scope} canCorrect={access.canCorrect} listKept={Boolean(delivery.draft?.rows.some((row) => row.status === "review"))}>{history}</NoReceivePanel>;
  }

  return (
    <div className="space-y-lg">
      <p className="break-words text-body text-grey" data-pilot-receiving-venue>
        Into stock at <span className="font-medium text-ink">{scope.venueName}</span>
      </p>

      <form className={`${styles.receiptForm} space-y-md`} onSubmit={search}>
        <label className="block text-control font-medium" htmlFor="receiving-query">
          Which wine arrived?
          <input className={INPUT} disabled={searchLocked} maxLength={200} id="receiving-query" name="q" aria-describedby="receiving-query-hint"
            onChange={(event) => { forgetSearchTyping(scope); setQuery(event.target.value); }} placeholder="Producer, wine, vintage or size" value={query} />
        </label>
        <p className="text-body-sm text-grey" id="receiving-query-hint">Type it from the invoice or label. Photos of invoices can’t be read yet.</p>
        <button aria-busy={busy} className={`${attempt ? SECONDARY : PRIMARY} w-full sm:w-auto`} data-pilot-receiving-search disabled={searchLocked} type="submit">
          {busy ? "Working…" : "Find wine"}
        </button>
      </form>

      {notice ? <p className={`break-words text-body-sm ${isNote(notice) ? "text-ink-soft" : "text-risk-ink"}`} data-pilot-receiving-notice role={isNote(notice) ? "status" : "alert"}>{notice}</p> : null}
      {delivery.other && delivery.draft ? <ListKeptElsewhere saved={delivery.other.value} mine={delivery.draft} disabled={busy} onKeep={resolveList} /> : null}
      {delivery.full && !delivery.draft?.rows.some((row) => row.status === "review" || isWaiting(row)) ? <div>
        <p role="status" className="text-body-sm text-ink-soft">This delivery has 100 wines, the most one delivery can hold, and every one is finished.</p>
        <PressButton className="mt-sm" disabled={busy || delivery.blocked} onClick={startNewDelivery}>Start a new delivery</PressButton>
      </div> : null}
      {(pending || recoveryBlocked && !asksWhich && !cost.stray) && !savingList ? (
        <p role="status" className="text-body-sm text-grey">
          {recoveryBlocked ? "This browser couldn’t keep or check your receiving entries, so nothing more can be sent yet."
            : "The receipt below isn’t confirmed as recorded. Send it again before starting another."}
        </p>
      ) : null}
      {pending && !savingList ? <PendingReceipt pending={pending} venueName={scope.venueName} /> : null}
      {lookup?.kind === "ambiguous" ? <MatchList lookup={lookup} disabled={searchLocked} headingRef={resultHeadingRef} onChoose={chooseCandidate} /> : null}
      {lookup?.kind === "not_found" ? (
        <div className="space-y-md">
          <p className="text-body text-grey" role="status">No wine in this venue’s catalog matches that search. Try the producer’s name alone.</p>
          {attempt || denied || delivery.needsRow || delivery.full || !query.trim() ? null : <MissingFromSearch receiving={receiving} scope={scope} locked={searchLocked} guard={guard} />}
        </div>
      ) : null}
      {denied ? <p role="status" className="text-body-sm text-grey">Your receiving access at this venue has ended. {pending || rowLocked || cost.boundPending
        ? "The save below may already be in stock. Ask an owner to restore your access, then send it again."
        : cost.unsaved ? "The cost you typed can’t be saved any more. Discard it below, then leave this page."
        : "Keep this page open until your entries below are kept."}</p> : null}
      {savingList ? null : <ReceiptForm receiving={receiving} scope={scope} rowLocked={rowLocked} ended={denied} headingRef={resultHeadingRef} onConfirm={confirm} />}
      <RecordedReceipt receiving={receiving} scope={scope} headingRef={resultHeadingRef}
        onAnother={() => { receiveAnother(); document.getElementById("receiving-query")?.focus(); }} />

      <section aria-labelledby="receiving-more-heading" className="space-y-md border-t border-rule pt-lg">
        <h2 className="text-control font-medium text-ink-soft" id="receiving-more-heading">Whole delivery or past receipts</h2>
        <div className={styles.csvReview}>
          <CsvReview delivery={delivery} onClear={clearedList} canClose={() => (cost.unsaved || cost.canLeave()) && delivery.canLeave()} guarded={listGuarded}
            locked={listLocked} list={{ scope, progress: listSave, save: saveList, reopen: reopenListRow, reset: resetListSave, costOpen }} />
        </div>
        {history}
        {access.kind === "known" && access.canReceive ? null : <button type="button" className="inline-flex min-h-11 items-center text-control text-ink-soft underline focus-ring disabled:text-ink-disabled" disabled={busy || guarded} onClick={() => void reloadContext()}>Check my access again</button>}
      </section>
    </div>
  );
}
