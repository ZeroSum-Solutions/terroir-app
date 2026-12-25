"use client";
import type { ReactNode } from "react";
import type { ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import { dayWords, groupByInvoice, type HistoryReceipt } from "@/domains/pilot/receiving/history-groups";
import { carriedCountWords, correctorWords, countOutcomeWords } from "@/domains/pilot/receiving/receipt-corrections";
import { costWords } from "@/domains/pilot/receiving/replacement-check";
import { formatVenueTime } from "../../today/venue-time";
import type { HistoryView, KnownCorrection, KnownCosts } from "./history-view";

const LINK = "inline-flex min-h-11 items-center text-left text-control underline focus-ring";
const vintage = (row: ReceiptHistoryRow) => row.vintageKind === "year" ? row.vintageYear : row.vintageKind === "non_vintage" ? "Non-vintage" : "Vintage not given";
export const receiptHeadingId = (receiptId: string) => `receipt-${receiptId}`;

/** Rendered only for a person who may see costs. */
function Cost({ costs }: { costs: KnownCosts }) {
  return <p className="mt-xs break-words text-control">{costs === "unread" ? "Costs can’t load right now." : costs.length ? `Cost: ${costWords(costs)}` : "No cost recorded"}</p>;
}

/** Who took this receipt back, why, and what became of a count of it. The same for everyone who can see the receipt. */
function Correction({ row, known }: { row: ReceiptHistoryRow; known: KnownCorrection | undefined }) {
  const note = known === "unread" || !known ? null : known.correction, carried = known === "unread" || !known ? null : known.carriedPackages;
  const outcome = note && countOutcomeWords(note);
  return <>
    {row.reversed ? <p className="mt-xs break-words text-control">Reversed{row.reversedAt ? ` ${formatVenueTime(row.reversedAt) ?? ""}` : ""}{note ? ` by ${correctorWords(note)}` : ""}</p> : null}
    {note ? <p className="mt-xs break-words text-control">Why: {note.reason}</p> : null}
    {outcome ? <p className="mt-xs text-control">{outcome}</p> : null}
    {carried === null ? null : <p className="mt-xs text-control">{carriedCountWords(carried)}</p>}
    {known === "unread" ? <p className="mt-xs text-control">{row.reversed ? "Who corrected this and why can’t load right now." : "Whether a count was carried over can’t load right now."}</p> : null}
  </>;
}

function ReceiptCard({ receipt, view, onOpen, correct }: { receipt: HistoryReceipt; view: HistoryView; onOpen: (receiptId: string) => void; correct: (row: ReceiptHistoryRow) => ReactNode }) {
  const [first] = receipt.lines, replacedBy = view.replacedBy.get(receipt.receiptId), corrects = first.correctsReceiptId, costs = view.costs?.get(receipt.receiptId);
  return <article aria-labelledby={receiptHeadingId(receipt.receiptId)} className="rounded-card border border-rule bg-surface p-md shadow-card">
    <h4 id={receiptHeadingId(receipt.receiptId)} tabIndex={-1} className="break-words text-control font-medium focus-ring">
      {receipt.lines.length === 1 ? `${first.producerName} ${first.wineName}` : `${receipt.lines.length} wines on one receipt`}</h4>
    {receipt.lines.map((row) => <p key={row.packageId} className="mt-xs break-words text-control">
      {receipt.lines.length > 1 ? `${row.producerName} ${row.wineName} · ` : ""}{row.packageCount} {row.packageCount === 1 ? "package" : "packages"} of {row.packageVolumeMl} ml · {vintage(row)}</p>)}
    <p className="mt-xs text-control text-grey">Received {formatVenueTime(first.receivedAt) ?? "at an unknown time"}</p>
    {costs ? <Cost costs={costs} /> : null}
    <Correction row={first} known={view.corrections.get(receipt.receiptId)} />
    <div className="flex flex-wrap gap-x-md">
      {replacedBy ? <button type="button" className={LINK} onClick={() => onOpen(replacedBy)}>Replaced by a later receipt</button> : null}
      {corrects ? <button type="button" className={LINK} onClick={() => onOpen(corrects)}>Corrects an earlier receipt</button> : null}
    </div>
    {correct(first)}
  </article>;
}

/** Receipts under their invoice reference and received day. */
export function ReceiptList({ view, onOpen, correct }: { view: HistoryView; onOpen: (receiptId: string) => void; correct: (row: ReceiptHistoryRow) => ReactNode }) {
  return <div className="space-y-lg">{groupByInvoice(view.rows).map((group) => <section key={group.key} aria-label={`${group.sourceRef}, ${dayWords(group.day)}`} className="space-y-sm">
    <div><h3 className="break-words font-serif text-subheading">{group.sourceRef}</h3><p className="text-control text-grey">{dayWords(group.day)}</p></div>
    {group.receipts.map((receipt) => <ReceiptCard key={receipt.receiptId} receipt={receipt} view={view} onOpen={onOpen} correct={correct} />)}
  </section>)}</div>;
}
