"use client";
import { isNote } from "./receiving-notes";
import { useRef, useState } from "react";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { PressButton } from "@/components/terroir-ui/press-button";
import { MAX_RECEIVING_CSV_BYTES } from "@/domains/pilot/receiving/reviewed-csv";
import { deliveryDeltas, deliveryTotals } from "@/domains/pilot/receiving/delivery-review";
import type { useDeliveryReview } from "./use-delivery-review";
import { INPUT } from "./receiving-styles";
export function CsvReview({ delivery, locked, onClear, canClose = () => true, guarded = false }: { delivery: ReturnType<typeof useDeliveryReview>; locked: boolean; onClear: () => void; canClose?: () => boolean; guarded?: boolean }) {
  const [text, setText] = useState(""), [notice, setNotice] = useState(""); const revision = useRef(0);
  const draft = delivery.draft, rows = draft?.rows ?? [], totals = deliveryTotals(rows), pending = rows.some(row => ["prepared", "legacy_pending"].includes(row.status));
  const editable = !locked && !delivery.blocked && rows.length === 0;
  const display = (value: number | null) => value === null ? "unknown" : String(value);
  return <section onClickCapture={event => { const button = (event.target as Element).closest("button"); if (button && (button.getAttribute("aria-label") === "Close action panel" || button.getAttribute("aria-expanded") === "true") && !canClose()) { event.preventDefault(); event.stopPropagation(); setNotice("Keep this list open until it is saved in this browser."); } }} onKeyDownCapture={event => { if (event.key === "Escape" && !canClose()) { event.preventDefault(); event.stopPropagation(); setNotice("Keep this list open until it is saved in this browser."); } }}>
    <ActionIsland label="Paste a delivery list" hint="Match a supplier’s whole list to your wines, one row at a time." title="Delivery list" dirty={pending || guarded} blockedMessage="A row in this list is still being saved. Finish it before closing.">
      <p className="text-control">Paste the supplier’s list or choose a CSV file, up to 64 KB and 100 rows. You then match each row to a wine and save it on its own.</p><p className="mt-xs break-words text-body-sm text-grey">Columns: product, planned, arrived, accepted, excluded, disposition, note, source_ref. A list with product, package_count, source_ref also works.</p>
      <label className="mt-md block text-control">Delivery list<textarea className={`${INPUT} min-h-32`} maxLength={MAX_RECEIVING_CSV_BYTES} disabled={!editable} value={draft?.kind === "csv" ? draft.sourceText : text} onChange={event => { ++revision.current; setText(event.target.value); }} /></label>
      <label className="mt-sm block text-control">Or choose a CSV or text file<input className="mt-xs block min-h-11 w-full text-control" type="file" accept=".csv,.txt,text/csv,text/plain" disabled={!editable} onChange={async event => {
        const file = event.target.files?.[0]; if (!file) return; const token = ++revision.current;
        if (file.size > MAX_RECEIVING_CSV_BYTES || !/\.(csv|txt)$/i.test(file.name)) { setNotice("Choose a CSV or text file of at most 64 KB."); return; }
        try { const value = await file.text(); if (token === revision.current) setText(value); } catch { setNotice("That file could not be read."); }
      }} /></label>
      <PressButton className="mt-md" disabled={!editable || !text} onClick={() => { if (!delivery.importText(text)) setNotice("Check the column names and row values, then load the list again."); else setNotice(""); }}>Load the list</PressButton>
      <p role="status" className="mt-md text-control">{rows.filter(row => ["recorded", "legacy_recorded"].includes(row.status)).length} saved · {rows.filter(row => row.status === "zero").length} none accepted · {pending ? 1 : 0} waiting for an answer · {rows.filter(row => row.status === "review").length} not saved yet</p>
      {rows.length ? <p className="mt-sm text-control">Totals in packages: ordered {display(totals.planned)} · arrived {display(totals.arrived)} · accepted {display(totals.accepted)} · turned away {display(totals.excluded)}. Counts nobody has checked stay unknown.</p> : null}
      <div className="mt-md grid gap-sm">{rows.map(row => { const deltas = deliveryDeltas(row); return <article key={row.id} className="rounded-card border border-rule p-md">
        <h3 className="break-words text-control">Row {row.sourceRow}: {row.sourceProduct || row.product}</h3><p className="mt-xs break-words text-control">Ordered {row.planned || "unknown"} · arrived {row.arrived || "unknown"} · accepted {row.accepted || "unknown"} · turned away {row.excluded || "unknown"} · {row.sourceRef}</p>
        <p className="mt-xs text-body-sm text-grey">Arrived against the order: {display(deltas.arrivedMinusPlanned)} · accepted against the order: {display(deltas.acceptedMinusPlanned)}.</p>
        {row.candidate ? <p className="mt-xs break-words text-body-sm text-grey">Matched to {row.candidate.producerName} {row.candidate.wineName} · {row.candidate.volumeMl} ml</p> : null}
        {row.note ? <p className="mt-xs break-words text-control">{row.disposition}: {row.note}</p> : null}
        {row.receipt || row.legacyReceiptId ? <p className="mt-xs text-control">Saved to stock.</p>
          : row.status === "zero" ? <p className="mt-xs text-control">None accepted. Nothing was added to stock.</p>
          : row.status === "prepared" || row.status === "legacy_pending" ? <p className="mt-xs text-control">Saved but not yet answered. Send this receipt again.</p>
            : <PressButton className="mt-sm" aria-pressed={draft?.activeRowId === row.id} disabled={locked || delivery.blocked || pending} onClick={() => delivery.select(row.id)}>Match row {row.sourceRow} to a wine</PressButton>}
      </article>; })}</div>
      {rows.length ? <PressButton className="mt-md" disabled={locked || pending || delivery.blocked} onClick={() => { if (delivery.clear()) { ++revision.current; setText(""); onClear(); } }}>Clear this list</PressButton> : null}
      <p role="status" className={`mt-sm text-control ${isNote(notice || delivery.notice) ? "text-ink-soft" : "text-risk-ink"}`}>{notice || delivery.notice}</p>{delivery.blocked ? <PressButton onClick={() => delivery.retryRetention()}>Try saving the list again</PressButton> : null}
    </ActionIsland></section>;
}
