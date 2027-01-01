"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SECTION_ROW_SURFACE, SectionRow } from "@/components/terroir-ui/section-row";
import { receiptsOf } from "@/domains/pilot/receiving/history-groups";
import type { HistoryFilter } from "@/domains/pilot/receiving/history-page";
import { receivingScopeSchema, type ReceivingScope } from "@/domains/pilot/receiving/review-draft";
import { cn } from "@/lib/utils";
import { CorrectionPanel } from "./correction-panel";
import { ReceiptDownload } from "./history/receipt-download";
import { availableReceiptFilters, filterHistoryView, receiptFilterLabel, type ReceiptStatusFilter } from "./history/receipt-filters";
import { receiptHeadingId, ReceiptList } from "./history/receipt-list";
import { ReceiptSearch } from "./history/receipt-search";
import { useReceiptPages } from "./history/use-receipt-pages";
import { lookupProduct, type LookupCandidateView, type PilotScopeView } from "./receiving-api";

const searching = (filter: HistoryFilter) => Boolean(filter.search || filter.from || filter.before);
const receipts = (count: number) => `${count} ${count === 1 ? "receipt" : "receipts"}`;
const FILTER_CHIP = "inline-flex min-h-11 items-center rounded-pill border px-md text-control font-medium focus-ring";

export function ReceiptHistory({ scope, candidate }: { scope: PilotScopeView; candidate: LookupCandidateView | null }) {
  const partition = useMemo(() => receivingScopeSchema.parse({ actorUserId: scope.actorUserId, businessId: scope.businessId, venueId: scope.venueId }), [scope.actorUserId, scope.businessId, scope.venueId]);
  const [opened, setOpened] = useState(false);
  if (!opened) return <SectionRow className={SECTION_ROW_SURFACE} label="Past receipts and corrections" hint="Look up a saved receipt, correct it or download the list." onClick={() => setOpened(true)} />;
  return <OpenHistory key={JSON.stringify(partition)} scope={scope} partition={partition} candidate={candidate} />;
}

function OpenHistory({ scope, partition, candidate }: { scope: PilotScopeView; partition: ReceivingScope; candidate: LookupCandidateView | null }) {
  const pages = useReceiptPages(partition); const { view, single, task, problem } = pages;
  const [notice, setNotice] = useState(""); const status = useRef<HTMLParagraphElement>(null);
  const [statusFilter, setStatusFilter] = useState<ReceiptStatusFilter>("all");
  const [prevTask, setPrevTask] = useState(task);
  /** A receipt to move to once it is on screen. */
  const [target, setTarget] = useState<string | null>(null);
  /** Receipt IDs already loaded before an older-page load, so focus lands on the first newly visible match. */
  const beforeOlderIds = useRef<ReadonlySet<string> | null>(null);
  /** Tracks which task just completed for post-commit focus handling. */
  const [olderSettled, setOlderSettled] = useState(0);

  if (prevTask !== task) {
    const finished = prevTask;
    setPrevTask(task);
    if (finished === "search" && task === null && !problem) {
      setStatusFilter("all");
    }
    if (finished === "older" && task === null && !problem) {
      setOlderSettled((n) => n + 1);
    }
  }

  if (statusFilter === "no_cost" && !view?.costs) {
    setStatusFilter("all");
  }

  const activeFilter: ReceiptStatusFilter = single ? "all" : statusFilter;
  const filteredView = useMemo(
    () => (view ? filterHistoryView(view, activeFilter) : null),
    [view, activeFilter],
  );
  const filteredReceipts = useMemo(
    () => (filteredView ? receiptsOf(filteredView.rows) : []),
    [filteredView],
  );

  useEffect(() => {
    if (olderSettled === 0 || !beforeOlderIds.current) return;
    const prev = beforeOlderIds.current;
    beforeOlderIds.current = null;
    const firstNew = filteredReceipts.find((receipt) => !prev.has(receipt.receiptId));
    if (firstNew) {
      const heading = document.getElementById(receiptHeadingId(firstNew.receiptId));
      heading?.focus();
    }
  }, [olderSettled, filteredReceipts]);

  useEffect(() => {
    if (!target) return;
    const heading = document.getElementById(receiptHeadingId(target));
    if (heading) { heading.focus(); queueMicrotask(() => setTarget(null)); }
  }, [target, view, activeFilter]);

  const retry = problem?.retry;
  const trouble = problem ? <div><p role="alert" className="text-control text-risk-ink">{problem.message}</p>
    {retry ? <PressButton className="mt-sm" onClick={retry}>Try again</PressButton> : null}</div> : null;
  if (!view || !filteredView) return <section>{problem ? <>{trouble}<p className="mt-xs text-control">Nothing can be corrected until they load.</p></> : <p role="status" className="text-control">Loading past receipts…</p>}</section>;

  const count = receiptsOf(view.rows).length; const current = view.filter;
  const { options: filterOptions } = single ? { options: [] } : availableReceiptFilters(view, statusFilter);
  const visibleCount = filteredReceipts.length;

  async function search(filter: HistoryFilter) {
    beforeOlderIds.current = null;
    setNotice("");
    const was = searching(current);
    if (await pages.search(filter)) {
      setNotice(searching(filter) ? "Search finished." : was ? "Search cleared." : "");
    }
  }
  async function older() {
    if (!view) return;
    beforeOlderIds.current = new Set(receiptsOf(view.rows).map((receipt) => receipt.receiptId));
    const first = await pages.older();
    if (first) setNotice("Older receipts were added.");
  }
  function open(receiptId: string) {
    beforeOlderIds.current = null;
    if (document.getElementById(receiptHeadingId(receiptId))) { setTarget(receiptId); return; }
    if (view && !single && statusFilter !== "all" && view.rows.some((row) => row.receiptId === receiptId)) {
      setStatusFilter("all");
      setTarget(receiptId);
      return;
    }
    setNotice(""); void pages.openOne(receiptId).then((found) => { if (found) setTarget(receiptId); });
  }
  const activeFilterWord = activeFilter === "all" ? null : receiptFilterLabel(activeFilter);
  const summary = single ? "Showing one receipt." : !count ? searching(view.filter) ? "No receipts match. Try fewer words or a wider range of days." : "No receipts at this venue yet."
    : activeFilterWord ? `Showing ${visibleCount} of ${count} loaded ${count === 1 ? "receipt" : "receipts"} (${activeFilterWord}).`
    : view.nextCursor ? `Showing the newest ${receipts(count)}${searching(view.filter) ? " that match" : ""}. Older ones are below.`
      : `Showing ${count === 1 ? "the only receipt" : `all ${receipts(count)}`}${searching(view.filter) ? " that match" : ""}.`;

  return <section className="space-y-md"><h2 className="break-words font-serif text-heading-sm">Past receipts · {scope.venueName}</h2>
    <p className="text-control text-grey">Each receipt as it was saved, with any corrections. {view.costs ? "The download leaves out costs and is not a stock count." : "The download is not a stock count."}</p>
    <ReceiptDownload scope={partition} />
    <ReceiptSearch busy={task === "search"} onSearch={(filter) => void search(filter)} />
    <CorrectionPanel scope={partition} canCorrect={view.permissions.canCorrect} canReplace={view.permissions.canReplace} candidate={candidate}
      search={(text) => lookupProduct(scope, text)} costs={view.costs ? { known: pages.knownCosts, read: pages.readCosts } : null} refresh={(receiptId) => void pages.refresh(receiptId)}>
      {(correct) => <div className="space-y-md">
        <p ref={status} tabIndex={-1} role="status" className="text-control text-ink-soft focus-ring">{task === "search" ? "Searching…" : task === "one" ? "Opening the receipt…" : `${notice ? `${notice} ` : ""}${summary}`}</p>
        {problem?.task === "older" ? null : trouble}
        {single ? <PressButton onClick={() => { pages.closeOne(); status.current?.focus(); }}>Back to the list</PressButton> : null}
        {!single && task !== "search" && filterOptions.length > 0 ? (
          <div role="group" aria-label="Filter loaded receipts" className="flex flex-wrap gap-xs">
            <button
              type="button"
              aria-pressed={statusFilter === "all"}
              onClick={() => setStatusFilter("all")}
              className={cn(FILTER_CHIP, statusFilter === "all" ? "border-ink bg-surface-inverse text-on-inverse" : "border-rule-strong bg-surface text-ink hover:bg-wash")}
            >
              All ({count})
            </button>
            {filterOptions.map((option) => {
              const selected = statusFilter === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setStatusFilter(selected ? "all" : option.id)}
                  className={cn(FILTER_CHIP, selected ? "border-ink bg-surface-inverse text-on-inverse" : "border-rule-strong bg-surface text-ink hover:bg-wash")}
                >
                  {option.label} ({option.count})
                </button>
              );
            })}
          </div>
        ) : null}
        {task === "search" ? null : visibleCount === 0 && activeFilterWord && count > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-sm rounded-card border border-rule bg-surface-raised p-md">
            <p className="text-control text-ink-soft">
              No loaded receipt matches “{activeFilterWord}”.{view.nextCursor ? " Use “Show older receipts” below to check earlier ones, or show all loaded receipts." : ""}
            </p>
            <PressButton size="sm" onClick={() => { setStatusFilter("all"); status.current?.focus(); }}>Show all receipts</PressButton>
          </div>
        ) : <ReceiptList view={filteredView} onOpen={open} correct={correct} />}
        {problem?.task === "older" ? trouble : null}
        {!single && task !== "search" && view.nextCursor ? <PressButton className="w-full sm:w-auto" busy={task === "older"} disabled={task !== null} onClick={() => void older()}>Show older receipts</PressButton> : null}
      </div>}
    </CorrectionPanel>
  </section>;
}
