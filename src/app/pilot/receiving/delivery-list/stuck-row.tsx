"use client";
import { useEffect, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import type { ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import { venueTimeInSentence } from "../../today/venue-time";
import { countWords, wineWords } from "./list-words";

/**
 * Says what is known of a row whose request was refused but may already be in stock, and shows the past receipts of its
 * wine. It never opens the row: no past receipt proves that an earlier try is not still on its way.
 */
export function StuckRow({ row, locked, load }: { row: DeliveryRow; locked: boolean; load: () => Promise<ReceiptHistoryRow[] | null> }) {
  const [past, setPast] = useState<ReceiptHistoryRow[] | "loading" | "unavailable" | null>(null);
  const live = useRef(true), shown = useRef<HTMLParagraphElement>(null);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => { if (Array.isArray(past)) shown.current?.focus(); }, [past]);
  async function look() {
    setPast("loading");
    const rows = await load();
    if (live.current) setPast(rows?.filter((item) => !item.reversed && item.packageId === row.candidate?.packageId) ?? "unavailable");
  }
  return <section aria-label={`Row ${row.sourceRow} is still unanswered`} className="rounded-card border border-rule-strong p-md" data-stuck-row>
    {Array.isArray(past) ? <>
      <p ref={shown} tabIndex={-1} className="break-words text-control focus-ring">{past.length ? `Past receipts of ${row.candidate ? wineWords(row.candidate) : row.product}:` : `No past receipt shown for this venue has ${row.candidate ? wineWords(row.candidate) : row.product}.`}</p>
      {past.length ? <ul className="mt-xs space-y-2xs">{past.map((item) => { const when = venueTimeInSentence(item.receivedAt); return <li key={item.receiptId} className="break-words text-body-sm text-ink-soft">{countWords(row, item.packageCount)} under {item.sourceRef}{when ? ` (${when})` : ""}</li>; })}</ul> : null}
      <p className="mt-sm text-body-sm text-ink-soft">Row {row.sourceRow} is still unanswered, so it can’t be changed. Don’t enter this delivery again somewhere else if it is shown here. Sending the row again won’t add it twice.</p>
    </> : <>
      <p className="text-control">Row {row.sourceRow} is still unanswered: an earlier try may already be in stock, so it can’t be changed. Look at the past receipts of this wine to see whether it came in.</p>
      {past === "unavailable" ? <p role="alert" className="mt-xs text-body-sm text-risk-ink">Past receipts can’t be read right now, so nobody can see whether it came in. Try again in a moment.</p> : null}
      <PressButton className="mt-sm" busy={past === "loading"} disabled={locked || past === "loading"} onClick={() => void look()}>Look at past receipts for row {row.sourceRow}</PressButton>
    </>}
  </section>;
}
