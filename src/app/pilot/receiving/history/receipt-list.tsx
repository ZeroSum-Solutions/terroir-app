"use client";
import type { ReactNode } from "react";
import type { ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import { dayWords, groupByInvoice, type HistoryReceipt } from "@/domains/pilot/receiving/history-groups";
import { costWords } from "@/domains/pilot/receiving/replacement-check";
import { formatVenueTime } from "../../today/venue-time";
import type { HistoryView, KnownCosts } from "./history-view";

const LINK = "inline-flex min-h-11 items-center text-left text-control underline focus-ring";
const vintage = (row: ReceiptHistoryRow) => row.vintageKind === "year" ? row.vintageYear : row.vintageKind === "non_vintage" ? "Non-vintage" : "Vintage not given";
export const receiptHeadingId = (receiptId: string) => `receipt-${receiptId}`;

/** A correction takes back a whole receipt, so one that names a single wine would hide the others. */
export const severalWines = (count: number) => `This receipt holds ${count} wines. A correction would take all of them back, so it can’t be corrected here yet.`;

/** Rendered only for a person who may see costs. */
function Cost({ costs }: { costs: KnownCosts }) {
  return <p className="mt-xs break-words text-control">{costs === "unread" ? "Costs can’t load right now." : costs.length ? `Cost: ${costWords(costs)}` : "No cost recorded"}</p>;
}

function ReceiptCard({ receipt, view, onOpen, correct }: { receipt: HistoryReceipt; view: HistoryView; onOpen: (receiptId: string) => void; correct: (row: ReceiptHistoryRow) => ReactNode }) {
  const [first] = receipt.lines, action = correct(first), replacedBy = view.replacedBy.get(receipt.receiptId), corrects = first.correctsReceiptId, costs = view.costs?.get(receipt.receiptId);
  return <article aria-labelledby={receiptHeadingId(receipt.receiptId)} className="rounded-card border border-rule bg-surface p-md shadow-card">
    <h4 id={receiptHeadingId(receipt.receiptId)} tabIndex={-1} className="break-words text-control font-medium focus-ring">
      {receipt.lines.length === 1 ? `${first.producerName} ${first.wineName}` : `${receipt.lines.length} wines on one receipt`}</h4>
    {receipt.lines.map((row) => <p key={row.packageId} className="mt-xs break-words text-control">
      {receipt.lines.length > 1 ? `${row.producerName} ${row.wineName} · ` : ""}{row.packageCount} {row.packageCount === 1 ? "package" : "packages"} of {row.packageVolumeMl} ml · {vintage(row)}</p>)}
    <p className="mt-xs text-control text-grey">Received {formatVenueTime(first.receivedAt) ?? "at an unknown time"}</p>
    {costs ? <Cost costs={costs} /> : null}
    {first.reversed ? <p className="mt-xs text-control">Reversed{first.reversedAt ? ` ${formatVenueTime(first.reversedAt) ?? ""}` : ""}</p> : null}
    <div className="flex flex-wrap gap-x-md">
      {replacedBy ? <button type="button" className={LINK} onClick={() => onOpen(replacedBy)}>Replaced by a later receipt</button> : null}
      {corrects ? <button type="button" className={LINK} onClick={() => onOpen(corrects)}>Corrects an earlier receipt</button> : null}
    </div>
    {action && receipt.lines.length > 1 ? <p className="mt-sm text-control text-ink-soft">{severalWines(receipt.lines.length)}</p> : action}
  </article>;
}

/** Receipts under their invoice reference and received day. */
export function ReceiptList({ view, onOpen, correct }: { view: HistoryView; onOpen: (receiptId: string) => void; correct: (row: ReceiptHistoryRow) => ReactNode }) {
  return <div className="space-y-lg">{groupByInvoice(view.rows).map((group) => <section key={group.key} aria-label={`${group.sourceRef}, ${dayWords(group.day)}`} className="space-y-sm">
    <div><h3 className="break-words font-serif text-subheading">{group.sourceRef}</h3><p className="text-control text-grey">{dayWords(group.day)}</p></div>
    {group.receipts.map((receipt) => <ReceiptCard key={receipt.receiptId} receipt={receipt} view={view} onOpen={onOpen} correct={correct} />)}
  </section>)}</div>;
}
