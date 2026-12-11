"use client";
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
  return <section onClickCapture={event => { const button = (event.target as Element).closest("button"); if (button && (button.getAttribute("aria-label") === "Close action panel" || button.getAttribute("aria-expanded") === "true") && !canClose()) { event.preventDefault(); event.stopPropagation(); setNotice("Keep the latest review open until it is retained."); } }} onKeyDownCapture={event => { if (event.key === "Escape" && !canClose()) { event.preventDefault(); event.stopPropagation(); setNotice("Keep the latest review open until it is retained."); } }}><p className="text-control text-grey">Invoice and label OCR is not configured. Read the invoice or label and enter its details manually, or paste a CSV. No file is uploaded to an OCR provider.</p>
    <ActionIsland label="Review delivery CSV" title="Retained delivery comparison" dirty={pending || guarded} blockedMessage="The current row has an exact saved request. Resolve it before closing.">
      <p className="text-control">Up to 64 KB and 100 source rows. Headers: product,planned,arrived,accepted,excluded,disposition,note,source_ref. The three-column product,package_count,source_ref format remains accepted; its count supplies planned packages for a new review. Each row records separately.</p>
      <label className="mt-md block text-control">CSV text<textarea className={`${INPUT} min-h-32`} maxLength={MAX_RECEIVING_CSV_BYTES} disabled={!editable} value={draft?.kind === "csv" ? draft.sourceText : text} onChange={event => { ++revision.current; setText(event.target.value); }} /></label>
      <label className="mt-sm block text-control">Choose CSV or text file<input className="mt-xs block min-h-11 w-full text-control" type="file" accept=".csv,.txt,text/csv,text/plain" disabled={!editable} onChange={async event => {
        const file = event.target.files?.[0]; if (!file) return; const token = ++revision.current;
        if (file.size > MAX_RECEIVING_CSV_BYTES || !/\.(csv|txt)$/i.test(file.name)) { setNotice("Choose a CSV/text file of at most 64 KB."); return; }
        try { const value = await file.text(); if (token === revision.current) setText(value); } catch { setNotice("The CSV file could not be read."); }
      }} /></label>
      <PressButton className="mt-md" disabled={!editable || !text} onClick={() => { if (!delivery.importText(text)) setNotice("Check the CSV headers and row values before retaining."); else setNotice(""); }}>Retain all delivery rows</PressButton>
      <p role="status" className="mt-md text-control">{rows.filter(row => ["recorded", "legacy_recorded"].includes(row.status)).length} recorded · {rows.filter(row => row.status === "zero").length} zero accepted · {pending ? 1 : 0} awaiting confirmation · {rows.filter(row => row.status === "review").length} not recorded</p>
      {rows.length ? <p className="mt-sm text-control">Totals in packages: planned {display(totals.planned)} · arrived {display(totals.arrived)} · accepted {display(totals.accepted)} · excluded {display(totals.excluded)}. Unknown legacy or unreviewed counts stay unknown.</p> : null}
      <div className="mt-md grid gap-sm">{rows.map(row => { const deltas = deliveryDeltas(row); return <article key={row.id} className="rounded-card border border-edge p-md">
        <h3 className="break-words text-control">Row {row.sourceRow}: {row.sourceProduct || row.product}</h3><p className="mt-xs break-words text-control">Planned {row.planned || "unknown"} · arrived {row.arrived || "unknown"} · accepted {row.accepted || "unknown"} · excluded {row.excluded || "unknown"} packages · {row.sourceRef}</p>
        <p className="mt-xs text-body-sm text-grey">Arrived minus planned {display(deltas.arrivedMinusPlanned)} · accepted minus planned {display(deltas.acceptedMinusPlanned)} packages.</p>
        {row.candidate ? <p className="mt-xs break-all text-body-sm text-grey">Reviewed package {row.candidate.packageId} · {row.candidate.volumeMl} ml</p> : null}
        {row.note ? <p className="mt-xs break-words text-control">{row.disposition}: {row.note}</p> : null}
        {row.receipt || row.legacyReceiptId ? <p className="mt-xs break-all text-control">Recorded receipt {row.receipt?.receiptId ?? row.legacyReceiptId}</p>
          : row.status === "zero" ? <p className="mt-xs text-control">Zero accepted. No receipt or stock operation.</p>
          : row.status === "prepared" || row.status === "legacy_pending" ? <p className="mt-xs text-control">Exact request retained. Retry this receipt.</p>
            : <PressButton className="mt-sm" aria-pressed={draft?.activeRowId === row.id} disabled={locked || delivery.blocked || pending} onClick={() => delivery.select(row.id)}>Review row {row.sourceRow} against approved products</PressButton>}
      </article>; })}</div>
      {rows.length ? <PressButton className="mt-md" disabled={locked || pending || delivery.blocked} onClick={() => { if (delivery.clear()) { ++revision.current; setText(""); onClear(); } }}>Clear this CSV review</PressButton> : null}
      <p role="status" className="mt-sm text-control text-risk-ink">{notice || delivery.notice}</p>{delivery.blocked ? <PressButton onClick={() => delivery.retryRetention()}>Retry retaining delivery review</PressButton> : null}
    </ActionIsland></section>;
}
