"use client";
import { isNote } from "./receiving-notes";
import { useMemo, useRef, useState } from "react";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { PressButton } from "@/components/terroir-ui/press-button";
import { MAX_RECEIVING_CSV_BYTES } from "@/domains/pilot/receiving/reviewed-csv";
import { deliveryDeltas, deliveryTotals } from "@/domains/pilot/receiving/delivery-review";
import type { useDeliveryReview } from "./use-delivery-review";
import { DeliveryList, ListProblems, type ListSave } from "./delivery-list/delivery-list";
import { readDeliveryList } from "@/domains/pilot/receiving/delivery-import";
import { INPUT } from "./receiving-styles";
export function CsvReview({ delivery, locked, onClear, canClose = () => true, guarded = false, list }: { delivery: ReturnType<typeof useDeliveryReview>; locked: boolean; onClear: () => void; canClose?: () => boolean; guarded?: boolean;
  /** Checks and saves the whole list together; without it each row is matched and saved by itself. */ list?: ListSave }) {
  const [text, setText] = useState(""), [notice, setNotice] = useState(""), [refused, setRefused] = useState(""); const revision = useRef(0);
  // The exact text whose numbers the person said count single containers. Only a person can tell; no column name or word can.
  const [counted, setCounted] = useState<string | null>(null), draft = delivery.draft, source = draft?.kind === "csv" ? draft.sourceText : text, unread = useMemo(() => readDeliveryList(source).unread, [source]);
  const rows = draft?.rows ?? [], totals = deliveryTotals(rows), pending = rows.some(row => ["prepared", "legacy_pending"].includes(row.status));
  const editable = !locked && !delivery.blocked && rows.length === 0;
  const display = (value: number | null) => value === null ? "unknown" : String(value);
  return <section onClickCapture={event => { const button = (event.target as Element).closest("button"); if (button && (button.getAttribute("aria-label") === "Close action panel" || button.getAttribute("aria-expanded") === "true") && !canClose()) { event.preventDefault(); event.stopPropagation(); setNotice("Keep this list open until it is saved in this browser."); } }} onKeyDownCapture={event => { if (event.key === "Escape" && !canClose()) { event.preventDefault(); event.stopPropagation(); setNotice("Keep this list open until it is saved in this browser."); } }}>
    <ActionIsland label="Paste a delivery list" hint="Check a supplier’s whole list, or your opening stock, and save it together." title="Delivery list" dirty={pending || guarded || list?.progress?.running === true} blockedMessage="A row in this list is still being saved. Finish it before closing.">
      <p className="text-control">Paste the supplier’s list, or a sheet of the stock you already have, up to 64 KB and 100 rows. You then check each wine and its number before anything is saved.</p><p className="mt-xs break-words text-body-sm text-grey">The first row names the columns, in any order, such as producer, wine, vintage, size, qty and invoice number. Separate them with commas or tabs, as a spreadsheet does. Quantities are single containers, such as bottles or kegs, not cases.</p>
      <label className="mt-md block text-control">Delivery list<textarea className={`${INPUT} min-h-32`} maxLength={MAX_RECEIVING_CSV_BYTES} disabled={!editable} value={source} onChange={event => { ++revision.current; setCounted(null); setText(event.target.value); }} /></label>
      <label className="mt-sm block text-control">Or choose a CSV or text file<input className="mt-xs block min-h-11 w-full text-control" type="file" accept=".csv,.txt,text/csv,text/plain" disabled={!editable} onChange={async event => {
        const file = event.target.files?.[0]; if (!file) return; const token = ++revision.current; setCounted(null);
        event.target.value = ""; // Otherwise a browser stays silent when the same file is chosen again.
        if (file.size > MAX_RECEIVING_CSV_BYTES || !/\.(csv|txt)$/i.test(file.name)) { setNotice("Choose a CSV or text file of at most 64 KB."); return; }
        try { const value = await file.text(); if (token === revision.current) { setCounted(null); setText(value); } } catch { setNotice("That file could not be read."); }
      }} /></label>
      {rows.length && !delivery.needsCount ? null : <div className="mt-md">
        {rows.length ? <p className="text-control">This list was kept before receiving asked what its numbers count. Say so once, then you can save its wines.</p> : null}
        {unread.length ? <p id="delivery-unread" className="break-words text-control">Receiving does not read these columns: {unread.join(", ")}. Check whether one of them says cases or packs.</p> : null}
        <label className="mt-xs flex min-h-11 items-center gap-sm text-control"><input type="checkbox" className="focus-ring h-5 w-5 shrink-0" aria-describedby={unread.length ? "delivery-unread" : undefined} checked={text !== "" && counted === text} disabled={rows.length ? delivery.blocked : !editable || !text} onChange={event => { if (rows.length) delivery.confirmCount(); else setCounted(event.target.checked ? text : null); }} />The numbers in this list count single containers, not cases.</label>
      </div>}
      <PressButton className="mt-md" disabled={!editable || !text || counted !== text} onClick={() => { setCounted(null); if (delivery.importText(text)) { list?.reset(); setNotice(""); setRefused(""); } else { setNotice(readDeliveryList(text).refusal ?? "Check the column names and row values, then load the list again."); setRefused(text); } }}>Load the list</PressButton>
      {rows.length && draft?.kind === "csv" ? <ListProblems text={draft.sourceText} loaded={rows} /> : refused && refused === text ? <ListProblems text={refused} loaded={[]} /> : null}
      <p role="status" className="mt-md text-control">{rows.filter(row => ["recorded", "legacy_recorded"].includes(row.status)).length} saved · {rows.filter(row => row.status === "zero").length} none accepted · {pending ? 1 : 0} waiting for an answer · {rows.filter(row => row.status === "review").length} not saved yet</p>
      {rows.length ? <p className="mt-sm text-control">Totals in packages: ordered {display(totals.planned)} · arrived {display(totals.arrived)} · accepted {display(totals.accepted)} · turned away {display(totals.excluded)}. Counts nobody has checked stay unknown.</p> : null}
      {list && draft?.kind === "csv" && rows.length ? <DeliveryList key={rows[0].id} delivery={delivery} list={list} locked={locked} /> : <div className="mt-md grid gap-sm">{rows.map(row => { const deltas = deliveryDeltas(row); return <article key={row.id} className="rounded-card border border-rule p-md">
        <h3 className="break-words text-control">Row {row.sourceRow}: {row.sourceProduct || row.product}</h3><p className="mt-xs break-words text-control">Ordered {row.planned || "unknown"} · arrived {row.arrived || "unknown"} · accepted {row.accepted || "unknown"} · turned away {row.excluded || "unknown"} · {row.sourceRef}</p>
        <p className="mt-xs text-body-sm text-grey">Arrived against the order: {display(deltas.arrivedMinusPlanned)} · accepted against the order: {display(deltas.acceptedMinusPlanned)}.</p>
        {row.candidate ? <p className="mt-xs break-words text-body-sm text-grey">Matched to {row.candidate.producerName} {row.candidate.wineName} · {row.candidate.volumeMl} ml</p> : null}
        {row.note ? <p className="mt-xs break-words text-control">{row.disposition}: {row.note}</p> : null}
        {row.receipt || row.legacyReceiptId ? <p className="mt-xs text-control">Saved to stock.</p>
          : row.status === "zero" ? <p className="mt-xs text-control">None accepted. Nothing was added to stock.</p>
          : row.status === "prepared" || row.status === "legacy_pending" ? <p className="mt-xs text-control">Not confirmed as saved yet. Send this receipt again.</p>
            : <PressButton className="mt-sm" aria-pressed={draft?.activeRowId === row.id} disabled={locked || delivery.blocked || pending} onClick={() => delivery.select(row.id)}>Match row {row.sourceRow} to a wine</PressButton>}
      </article>; })}</div>}
      {rows.length ? <PressButton className="mt-md" disabled={locked || pending || delivery.blocked} onClick={() => { if (delivery.clear()) { ++revision.current; setCounted(null); setText(""); list?.reset(); onClear(); } }}>Clear this list</PressButton> : null}
      <p role="status" className={`mt-sm text-control ${isNote(notice || delivery.notice) ? "text-ink-soft" : "text-risk-ink"}`}>{notice || delivery.notice}</p>{delivery.blocked ? <PressButton onClick={() => delivery.retryRetention()}>Try saving the list again</PressButton> : null}
    </ActionIsland></section>;
}
