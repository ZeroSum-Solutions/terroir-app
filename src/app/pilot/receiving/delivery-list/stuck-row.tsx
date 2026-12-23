"use client";
import { useEffect, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import type { ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import { venueTimeInSentence } from "../../today/venue-time";
import { countWords, wineWords } from "./list-words";

/**
 * The way out for a row whose request can't be taken as it is, but may already be in stock. Past receipts have to be
 * read and shown before the row can be opened, and opening it sends nothing.
 */
export function StuckRow({ row, locked, load, onOpen }: { row: DeliveryRow; locked: boolean; load: () => Promise<ReceiptHistoryRow[] | null>; onOpen: () => void }) {
  const [past, setPast] = useState<ReceiptHistoryRow[] | "loading" | "unavailable" | null>(null);
  const live = useRef(true), shown = useRef<HTMLParagraphElement>(null);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => { if (Array.isArray(past)) shown.current?.focus(); }, [past]);
  async function look() {
    setPast("loading");
    const rows = await load();
    if (live.current) setPast(rows?.filter((item) => !item.reversed && item.packageId === row.candidate?.packageId) ?? "unavailable");
  }
  return <section aria-label={`Row ${row.sourceRow} can’t be saved as it is`} className="rounded-card border border-rule-strong p-md" data-stuck-row>
    {Array.isArray(past) ? <>
      <p ref={shown} tabIndex={-1} className="break-words text-control focus-ring">{past.length ? `Past receipts of ${row.candidate ? wineWords(row.candidate) : row.product}:` : `No past receipt shown for this venue has ${row.candidate ? wineWords(row.candidate) : row.product}.`}</p>
      {past.length ? <ul className="mt-xs space-y-2xs">{past.map((item) => { const when = venueTimeInSentence(item.receivedAt); return <li key={item.receiptId} className="break-words text-body-sm text-ink-soft">{countWords(row, item.packageCount)} under {item.sourceRef}{when ? ` (${when})` : ""}</li>; })}</ul> : null}
      <p className="mt-sm text-body-sm text-ink-soft">If this delivery is listed here, don’t open the row: saving it again would count it twice. Opening it sends nothing by itself.</p>
      <PressButton className="mt-sm" disabled={locked} onClick={onOpen}>Open row {row.sourceRow} for changes</PressButton>
    </> : <>
      <p className="text-control">Row {row.sourceRow} can’t be saved as it is. Look at the past receipts of this wine first, then you can open the row.</p>
      {past === "unavailable" ? <p role="alert" className="mt-xs text-body-sm text-risk-ink">Past receipts can’t be read right now, so the row stays as it is. Try again in a moment.</p> : null}
      <PressButton className="mt-sm" busy={past === "loading"} disabled={locked || past === "loading"} onClick={() => void look()}>Look at past receipts for row {row.sourceRow}</PressButton>
    </>}
  </section>;
}
