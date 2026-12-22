"use client";
import { useEffect, useMemo, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SECTION_ROW_SURFACE, SectionRow } from "@/components/terroir-ui/section-row";
import { receivingScopeSchema } from "@/domains/pilot/receiving/review-draft";
import type { receiptHistorySchema } from "@/domains/pilot/receiving/history";
import type { z } from "zod";
import type { LookupCandidateView, PilotScopeView } from "./receiving-api";
import { loadReceiptHistory, receivingScopeQuery } from "./history-api";
import { CorrectionPanel } from "./correction-panel";
import { formatVenueTime } from "../today/venue-time";
export function ReceiptHistory({ scope, candidate }: { scope: PilotScopeView; candidate: LookupCandidateView | null }) {
  const partition = useMemo(() => receivingScopeSchema.parse({ actorUserId: scope.actorUserId, businessId: scope.businessId, venueId: scope.venueId }), [scope.actorUserId, scope.businessId, scope.venueId]);
  const [opened, setOpened] = useState(false); const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ revision: number; scopeKey: string; data: z.infer<typeof receiptHistorySchema> } | null>(null);
  const [unavailable, setUnavailable] = useState(false); const scopeKey = JSON.stringify(partition);
  useEffect(() => { if (!opened) return; const controller = new AbortController();
    void loadReceiptHistory(partition, controller.signal).then((data) => { if (!controller.signal.aborted) { setResult({ revision, scopeKey, data }); setUnavailable(false); } })
      .catch(() => { if (!controller.signal.aborted) setUnavailable(true); }); return () => controller.abort();
  }, [opened, revision, partition, scopeKey]);
  if (!opened) return <SectionRow className={SECTION_ROW_SURFACE} label="Past receipts and corrections" hint="Look up a saved receipt, correct it or download the list." onClick={() => setOpened(true)} />;
  const data = result?.revision === revision && result.scopeKey === scopeKey ? result.data : null;
  if (!data) return <section><p role="status" className="text-control">{unavailable ? "Past receipts can’t load right now, so nothing can be corrected yet." : "Loading past receipts…"}</p>{unavailable ? <PressButton className="mt-sm" onClick={() => setRevision((value) => value + 1)}>Try again</PressButton> : null}</section>;
  return <section className="space-y-md"><h2 className="break-words font-serif text-heading-sm">Past receipts · {scope.venueName}</h2>
    <p className="text-control text-grey">Each receipt as it was saved, with any corrections. The download leaves out costs and is not a stock count.</p>
    <a className="inline-flex min-h-11 items-center text-control underline focus-ring" href={`/api/pilot/receiving/export${receivingScopeQuery(partition)}`} download>Download past receipts (CSV)</a>
    {!data.rows.length ? <p className="text-control">No receipts at this venue yet.</p> : null}
    <CorrectionPanel key={scopeKey} scope={partition} canCorrect={data.permissions.canCorrect} canReplace={data.permissions.canReplace} candidate={candidate} refresh={() => setRevision((value) => value + 1)}>
      {(correct) => <div className="grid gap-sm">{data.rows.map((row) => { const replacement = data.rows.find((next) => next.correctsReceiptId === row.receiptId); return <article key={`${row.receiptId}:${row.packageId}`} className="rounded-card border border-rule bg-surface p-md shadow-card"><h3 id={`receipt-${row.receiptId}`} tabIndex={-1} className="break-words text-control font-medium">{row.producerName} {row.wineName}</h3><p className="mt-xs break-words text-control">{row.packageCount} {row.packageCount === 1 ? "package" : "packages"} of {row.packageVolumeMl} ml · {row.sourceRef}</p><p className="mt-xs text-control text-grey">{formatVenueTime(row.receivedAt) ?? "Time not recorded"} · {row.vintageKind === "year" ? row.vintageYear : row.vintageKind === "non_vintage" ? "Non-vintage" : "Vintage not given"}</p>{row.reversed ? <p className="mt-xs text-control">Reversed{row.reversedAt ? ` ${formatVenueTime(row.reversedAt) ?? ""}` : ""}</p> : null}{replacement ? <a className="inline-flex min-h-11 items-center break-all text-control underline focus-ring" href={`#receipt-${replacement.receiptId}`} onClick={() => document.getElementById(`receipt-${replacement.receiptId}`)?.focus()}>Replaced by a later receipt</a> : null}{row.correctsReceiptId ? <a className="inline-flex min-h-11 items-center break-all text-control underline focus-ring" href={`#receipt-${row.correctsReceiptId}`} onClick={() => document.getElementById(`receipt-${row.correctsReceiptId}`)?.focus()}>Corrects an earlier receipt</a> : null}{correct(row)}</article>; })}</div>}
    </CorrectionPanel>
  </section>;
}
