"use client";
import { useId, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { PosWorkspace } from "@/domains/pilot/pos/contract";
import { buildPosExceptions, filterPosExceptions, POS_EXCEPTION_FILTERS, type PosExceptionFilter, type PosEvidenceRow } from "@/domains/pilot/pos/exceptions";
const LABELS: Record<PosExceptionFilter, string> = { all: "All evidence", unlinked_sales: "Unlinked sales", unmatched_pours: "Unmatched pours", reversed_links: "Reversed links", ambiguous_revisions: "Ambiguous revisions", commercial_status: "Void and refund records", undone_pours: "Undone unlinked pours" };
function EvidenceRow({row,workspace}:{row:PosEvidenceRow;workspace:PosWorkspace}) {
  const {observation:o,pour,link} = row;
  const packageId = o?.packageId ?? pour!.packageId;
  const format = workspace.packages.find(p => p.packageId === packageId);
  return <article className="min-w-0 break-words rounded-card border border-rule p-sm text-control" data-classification={row.classification}>
    <p className="font-serif">{format?.label ?? "Format label unavailable"}</p>
    <p className="mt-xs font-mono">Package {packageId}</p>
    {o ? <><p className="mt-xs">{o.sourceEventId} · revision {o.sourceRevision} · {o.financialStatus} · {o.quantityMl} ml</p><p className="mt-xs">{o.sourceSystem} · {o.occurredAt} · {o.provenance}</p><p className="mt-xs font-mono">Observation {o.id}</p></> : <><p className="mt-xs">Physical pour · {pour!.quantityMl} ml · {pour!.occurredAt}</p><p className="mt-xs font-mono">Physical event {pour!.id} · bottle {pour!.bottleId}</p></>}
    {row.reasons.map(reason=><p key={reason} className={`mt-xs ${pour?.undone && link ? "text-risk-ink" : ""}`}>{reason}</p>)}
    {link && pour && <details className="mt-sm"><summary className="flex min-h-11 cursor-pointer items-center rounded-[14px] focus-ring">Immutable link details</summary><div className="space-y-xs font-mono"><p>Link {link.id} · {link.linkedAt}</p><p>Linked to existing pour {pour.id}</p><p>Bottle {pour.bottleId} · {pour.quantityMl} ml · {pour.occurredAt}</p><p>{pour.undone ? "Physical event undone" : "Physical event not undone"}</p></div></details>}
  </article>;
}
export function PosExceptions({workspace}:{workspace:PosWorkspace}) {
  const [filter,setFilter] = useState<PosExceptionFilter>("all");
  const selectId = useId();
  const summary = buildPosExceptions(workspace);
  if (summary.status === "unavailable") return <div role="status">{summary.reason}</div>;
  const rows = filterPosExceptions(summary,filter);
  return <section aria-label="Reconciliation exceptions" className="min-w-0 space-y-sm">
    <h4 className="font-serif text-subheading">Commercial observations and physical pours</h4>
    <p className="text-control">Filters inspect the same scoped evidence. Viewing makes no correction, link or stock change.</p>
    <label htmlFor={selectId} className="block text-control">Evidence filter<select id={selectId} aria-label="Evidence filter" value={filter} onChange={e=>setFilter(e.target.value as PosExceptionFilter)} className="mt-xs min-h-12 w-full rounded-[14px] border border-rule bg-surface px-sm py-xs text-base focus-ring">{POS_EXCEPTION_FILTERS.map(value=><option key={value} value={value}>{LABELS[value]} ({summary.counts[value]})</option>)}</select></label>
    <p role="status" className="text-control">{rows.length} {rows.length === 1 ? "record" : "records"} · {LABELS[filter]}</p>
    {!summary.rows.length ? <p className="text-control">No commercial observations or physical pours are recorded in this scope.</p> : !rows.length ? <p className="text-control">No records match this filter in this scope.</p> : <div className="space-y-sm">{rows.map(row=><EvidenceRow key={row.key} row={row} workspace={workspace}/>)}</div>}
    {filter !== "all" && <PressButton onClick={()=>setFilter("all")}>Clear filters</PressButton>}
    <p className="text-control text-grey">Void and refund records remain commercial history. Superseded records require authoritative revision evidence; this read supplies none.</p>
  </section>;
}
