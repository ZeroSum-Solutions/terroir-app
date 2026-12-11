"use client";
import { useEffect, useMemo, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { receivingScopeSchema } from "@/domains/pilot/receiving/review-draft";
import type { receiptHistorySchema } from "@/domains/pilot/receiving/history";
import type { z } from "zod";
import type { LookupCandidateView, PilotScopeView } from "./receiving-api";
import { loadReceiptHistory, receivingScopeQuery } from "./history-api";
import { CorrectionPanel } from "./correction-panel";
export function ReceiptHistory({ scope, candidate }: { scope: PilotScopeView; candidate: LookupCandidateView | null }) {
  const partition = useMemo(() => receivingScopeSchema.parse({ actorUserId: scope.actorUserId, businessId: scope.businessId, venueId: scope.venueId }), [scope.actorUserId, scope.businessId, scope.venueId]);
  const [opened, setOpened] = useState(false); const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ revision: number; scopeKey: string; data: z.infer<typeof receiptHistorySchema> } | null>(null);
  const [unavailable, setUnavailable] = useState(false); const scopeKey = JSON.stringify(partition);
  useEffect(() => { if (!opened) return; const controller = new AbortController();
    void loadReceiptHistory(partition, controller.signal).then((data) => { if (!controller.signal.aborted) { setResult({ revision, scopeKey, data }); setUnavailable(false); } })
      .catch(() => { if (!controller.signal.aborted) setUnavailable(true); }); return () => controller.abort();
  }, [opened, revision, partition, scopeKey]);
  if (!opened) return <PressButton onClick={() => setOpened(true)}>View receipt history and corrections</PressButton>;
  const data = result?.revision === revision && result.scopeKey === scopeKey ? result.data : null;
  if (!data) return <section><p role="status" className="text-control">{unavailable ? "Receipt history is unavailable. No correction controls are shown." : "Loading authorized receipt history…"}</p>{unavailable ? <PressButton className="mt-sm" onClick={() => setRevision((value) => value + 1)}>Retry history read</PressButton> : null}</section>;
  return <section className="space-y-md"><h2 className="font-serif text-heading-sm">Receipt history · {scope.venueName}</h2>
    <p className="text-control text-grey">Original receipts and correction links for this venue. This export contains receipt history, excluding cost; it is not a current stock balance report.</p>
    <a className="inline-flex min-h-11 items-center text-control underline focus-ring" href={`/api/pilot/receiving/export${receivingScopeQuery(partition)}`} download>Download receipt history CSV</a>
    {!data.rows.length ? <p className="text-control">No receipts are visible in this venue.</p> : null}
    <div className="grid gap-sm">{data.rows.map((row) => { const replacement = data.rows.find((next) => next.correctsReceiptId === row.receiptId); return <article key={`${row.receiptId}:${row.packageId}`} className="rounded-card border border-edge p-md"><h3 id={`receipt-${row.receiptId}`} tabIndex={-1} className="break-all text-control font-medium">{row.producerName} {row.wineName} · receipt {row.receiptId}</h3><p className="mt-xs break-words text-control">{row.packageCount} packages of {row.packageVolumeMl} ml · {row.sourceRef}</p><p className="mt-xs text-control text-grey">{row.receivedAt} · {row.vintageKind === "year" ? row.vintageYear : row.vintageKind}</p>{row.reversed ? <p className="mt-xs break-all text-control">Reversed at {row.reversedAt} · correction event {row.correctionEventId}</p> : null}{replacement ? <a className="inline-flex min-h-11 items-center break-all text-control underline focus-ring" href={`#receipt-${replacement.receiptId}`} onClick={() => document.getElementById(`receipt-${replacement.receiptId}`)?.focus()}>Replaced by receipt {replacement.receiptId}</a> : null}{row.correctsReceiptId ? <a className="inline-flex min-h-11 items-center break-all text-control underline focus-ring" href={`#receipt-${row.correctsReceiptId}`} onClick={() => document.getElementById(`receipt-${row.correctsReceiptId}`)?.focus()}>Replaces receipt {row.correctsReceiptId}</a> : null}</article>; })}</div>
    <CorrectionPanel key={scopeKey} scope={partition} rows={data.rows} canCorrect={data.permissions.canCorrect} canReplace={data.permissions.canReplace} candidate={candidate} refresh={() => setRevision((value) => value + 1)} />
  </section>;
}
