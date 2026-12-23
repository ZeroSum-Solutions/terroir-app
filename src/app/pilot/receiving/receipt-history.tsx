"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SECTION_ROW_SURFACE, SectionRow } from "@/components/terroir-ui/section-row";
import { receiptsOf } from "@/domains/pilot/receiving/history-groups";
import type { HistoryFilter } from "@/domains/pilot/receiving/history-page";
import { receivingScopeSchema, type ReceivingScope } from "@/domains/pilot/receiving/review-draft";
import { CorrectionPanel } from "./correction-panel";
import { ReceiptDownload } from "./history/receipt-download";
import { receiptHeadingId, ReceiptList } from "./history/receipt-list";
import { ReceiptSearch } from "./history/receipt-search";
import type { UnsavedCorrection } from "./history/unsaved-correction";
import { useReceiptPages, type HistoryProblem } from "./history/use-receipt-pages";
import { lookupProduct, type LookupCandidateView, type PilotScopeView } from "./receiving-api";

const searching = (filter: HistoryFilter) => Boolean(filter.search || filter.from || filter.before);
const receipts = (count: number) => `${count} ${count === 1 ? "receipt" : "receipts"}`;

export function ReceiptHistory({ scope, candidate, saved = 0, unsaved }: { scope: PilotScopeView; candidate: LookupCandidateView | null;
  /** Goes up each time a receipt is saved on this screen, so an open list is read again. */ saved?: number;
  /** Holds a correction this device could not save, for when this part leaves the screen. */ unsaved?: UnsavedCorrection }) {
  const partition = useMemo(() => receivingScopeSchema.parse({ actorUserId: scope.actorUserId, businessId: scope.businessId, venueId: scope.venueId }), [scope.actorUserId, scope.businessId, scope.venueId]);
  const [opened, setOpened] = useState(() => unsaved?.waiting() === true);
  if (!opened) return <SectionRow className={SECTION_ROW_SURFACE} label="Past receipts and corrections" hint="Look up a saved receipt, correct it or download the list." onClick={() => setOpened(true)} />;
  return <OpenHistory key={JSON.stringify(partition)} scope={scope} partition={partition} candidate={candidate} saved={saved} unsaved={unsaved} />;
}

function Trouble({ problem }: { problem: HistoryProblem | null }) {
  if (!problem) return null;
  return <div><p role="alert" className="text-control text-risk-ink">{problem.message}</p>
    {problem.retry ? <PressButton className="mt-sm" onClick={problem.retry}>Try again</PressButton> : null}</div>;
}

function OpenHistory({ scope, partition, candidate, saved, unsaved }: { scope: PilotScopeView; partition: ReceivingScope; candidate: LookupCandidateView | null; saved: number; unsaved?: UnsavedCorrection }) {
  const pages = useReceiptPages(partition, saved); const { view, single, task, problem } = pages;
  const [notice, setNotice] = useState(""); const status = useRef<HTMLParagraphElement>(null);
  /** A receipt to move to once it is on screen. */
  const [target, setTarget] = useState<string | null>(null);
  useEffect(() => {
    if (!target) return;
    const heading = document.getElementById(receiptHeadingId(target));
    if (heading) { heading.focus(); queueMicrotask(() => setTarget(null)); }
  }, [target, view]);

  const trouble = <Trouble problem={problem} />, behind = <Trouble problem={pages.behind} />;
  if (!view) return <section>{pages.behind ? behind : problem ? <>{trouble}<p className="mt-xs text-control">Nothing can be corrected until they load.</p></> : <p role="status" className="text-control">Loading past receipts…</p>}</section>;

  const count = receiptsOf(view.rows).length;
  async function search(filter: HistoryFilter) { setNotice(""); if (await pages.search(filter)) setNotice(searching(filter) ? "Search finished." : "Newest first."); }
  async function older() { const first = await pages.older(); if (first) { setNotice("Older receipts were added."); setTarget(first); } }
  function open(receiptId: string) {
    if (document.getElementById(receiptHeadingId(receiptId))) { setTarget(receiptId); return; }
    setNotice(""); void pages.openOne(receiptId).then((found) => { if (found) setTarget(receiptId); });
  }
  const summary = single ? "Showing one receipt." : !count ? searching(view.filter) ? "No receipts match. Try fewer words or a wider range of days." : "No receipts at this venue yet."
    : view.nextCursor ? `Showing the newest ${receipts(count)}${searching(view.filter) ? " that match" : ""}. Older ones are below.`
      : `Showing ${count === 1 ? "the only receipt" : `all ${receipts(count)}`}${searching(view.filter) ? " that match" : ""}.`;

  return <section className="space-y-md"><h2 className="break-words font-serif text-heading-sm">Past receipts · {scope.venueName}</h2>
    <p className="text-control text-grey">Each receipt as it was saved, with any corrections. {view.costs ? "The download leaves out costs and is not a stock count." : "The download is not a stock count."}</p>
    <ReceiptDownload scope={partition} />
    <ReceiptSearch busy={task === "search"} onSearch={(filter) => void search(filter)} />
    <CorrectionPanel scope={partition} canCorrect={view.permissions.canCorrect} canReplace={view.permissions.canReplace} candidate={candidate} unsaved={unsaved}
      search={(text) => lookupProduct(scope, text)} costs={view.costs ? { known: pages.knownCosts, read: pages.readCosts } : null} receiptLines={pages.receiptLines} refresh={(receiptId) => void pages.refresh(receiptId)}>
      {(correct) => <div className="space-y-md">
        <p ref={status} tabIndex={-1} role="status" className="text-control text-ink-soft focus-ring">{task === "search" ? "Searching…" : task === "one" ? "Opening the receipt…" : `${notice ? `${notice} ` : ""}${summary}`}</p>
        {behind}
        {problem?.task === "older" ? null : trouble}
        {single ? <PressButton onClick={() => { pages.closeOne(); status.current?.focus(); }}>Back to the list</PressButton> : null}
        {task === "search" ? null : <ReceiptList view={view} onOpen={open} correct={correct} />}
        {problem?.task === "older" ? trouble : null}
        {!single && task !== "search" && view.nextCursor ? <PressButton className="w-full sm:w-auto" busy={task === "older"} disabled={task !== null} onClick={() => void older()}>Show older receipts</PressButton> : null}
      </div>}
    </CorrectionPanel>
  </section>;
}
