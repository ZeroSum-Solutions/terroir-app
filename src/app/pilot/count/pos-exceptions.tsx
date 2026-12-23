"use client";
import { useId, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { posWineNames, type PosWorkspace } from "@/domains/pilot/pos/contract";
import { SALE_KIND_WORDS } from "./pos-sale-fields";
import { readableTime, shortRef } from "../service/service-words";
import { buildPosExceptions, filterPosExceptions, POS_EXCEPTION_FILTERS, type PosExceptionFilter, type PosEvidenceRow } from "@/domains/pilot/pos/exceptions";
const PLAIN: Record<string, string> = {
  "Multiple opaque source revisions; current revision and superseded records cannot be established. No sale is suggested for linking.": "This till record has more than one version and the latest can’t be told apart, so it isn’t offered for matching.",
  "Commercial status only; no stock restoration": "Void or refund: stock doesn’t change and no bottle goes back.",
  "The linked physical pour was later undone. This discrepancy does not infer a commercial void, refund or another stock effect.": "The matched pour was undone later. That doesn’t mean the sale was voided or refunded, and stock isn’t changed.",
  "Unlinked commercial sale: no immutable physical pour link is recorded.": "This sale isn’t matched to a pour yet.",
  "Linked commercial evidence: the existing physical pour remains recorded.": "Matched to a pour. The pour is still recorded.",
  "This physical pour was undone and has no commercial link. It is not an unmatched active pour.": "This pour was undone and isn’t matched to a sale. It isn’t counted as a pour waiting for a sale.",
  "This physical pour was recorded as given away. No commercial sale is expected for it.": "This pour was given away, so no sale is expected for it.",
  "Unmatched physical pour: no immutable commercial observation link is recorded. Matching format or volume alone does not establish a sale.": "This pour isn’t matched to a sale. Having the same wine and ml doesn’t prove it was sold.",
  "POS reconciliation access is not assigned. No commercial rows were read.": "You don’t have access to sales records here. Nothing was read.",
  "Reconciliation evidence is inconsistent or incomplete. Exception counts are unavailable; reload the scoped evidence.": "The sales and pours don’t line up, so the list can’t be shown. Reload the page.",
};
const plain = (text: string) => PLAIN[text] ?? text;
const LABELS: Record<PosExceptionFilter, string> = { all: "Everything", unlinked_sales: "Sales not matched to a pour", unmatched_pours: "Pours not matched to a sale", reversed_links: "Matches later undone", ambiguous_revisions: "Sales with more than one version", commercial_status: "Voids and refunds", undone_pours: "Undone pours not matched" };
function EvidenceRow({row,names,period}:{row:PosEvidenceRow;names:ReadonlyMap<string,string>;/** The dates on screen. */period?:PosWorkspace["period"]}) {
  const {observation:o,pour,link} = row;
  const packageId = o?.packageId ?? pour!.packageId;
  const at = (iso:string) => Date.parse(iso), older = !!pour?.undone && !!period && at(pour.occurredAt) < at(period.from);
  // A matched pour can also be here because its sale is on these dates.
  const withSale = !!o && !!period && at(o.occurredAt) >= at(period.from) && at(o.occurredAt) < at(period.to);
  return <article className="min-w-0 break-words rounded-card border border-rule p-sm text-control" data-classification={row.classification}>
    <p className="font-serif">{names.get(packageId) ?? "Wine name not available"}</p>
    {o ? <><p className="mt-xs">Till record {o.sourceEventId} (version {o.sourceRevision}) · {SALE_KIND_WORDS[o.financialStatus]} · {o.quantityMl} ml</p><p className="mt-xs">{readableTime(o.occurredAt)} · {o.provenance === "manual" ? "entered by hand" : "test data from a file"} · ref {shortRef(o.id)}</p></> : <><p className="mt-xs">Pour · {pour!.quantityMl} ml · {readableTime(pour!.occurredAt)}</p><p className="mt-xs">Bottle ref {shortRef(pour!.bottleId)} · pour ref {shortRef(pour!.id)}</p></>}
    {row.reasons.map(reason=><p key={reason} className={`mt-xs ${pour?.undone && link ? "text-risk-ink" : ""}`}>{plain(reason)}</p>)}
    {older && <p className="mt-xs">This pour is from before the dates shown. It is here because {withSale ? "its sale is on them or it was undone on them" : "it was undone on them"}.</p>}
    {link && pour && <details className="mt-sm"><summary className="flex min-h-11 cursor-pointer items-center rounded-[14px] focus-ring">Match details</summary><div className="space-y-xs"><p>Matched {readableTime(link.linkedAt)} · ref {shortRef(link.id)}</p><p>Pour ref {shortRef(pour.id)} · bottle ref {shortRef(pour.bottleId)}</p><p>{pour.quantityMl} ml poured {readableTime(pour.occurredAt)}</p><p>{pour.undone ? "Pour undone" : "Pour not undone"}</p></div></details>}
  </article>;
}
export function PosExceptions({workspace}:{workspace:PosWorkspace}) {
  const [filter,setFilter] = useState<PosExceptionFilter>("all");
  const selectId = useId();
  const summary = buildPosExceptions(workspace);
  if (summary.status === "unavailable") return <div role="status">{plain(summary.reason)}</div>;
  const rows = filterPosExceptions(summary,filter), names = posWineNames(workspace);
  return <section aria-label="Sales and pours" className="min-w-0 space-y-sm">
    <h4 className="font-serif text-subheading">Sales and pours side by side</h4>
    <p className="text-control">Filters only change what you see. Looking here doesn’t match anything or change stock.</p>
    <label htmlFor={selectId} className="block text-control">Show sales and pours<SelectField id={selectId} aria-label="Show sales and pours" value={filter} onChange={e=>setFilter(e.target.value as PosExceptionFilter)} className="mt-xs min-h-12 w-full rounded-[14px] border border-rule bg-surface px-sm py-xs text-base focus-ring">{POS_EXCEPTION_FILTERS.map(value=><option key={value} value={value}>{LABELS[value]} ({summary.counts[value]})</option>)}</SelectField></label>
    <p role="status" className="text-control">{rows.length} {rows.length === 1 ? "record" : "records"} · {LABELS[filter]}</p>
    {!summary.rows.length ? <p className="text-control">{workspace.period ? "No sales or pours are recorded on these dates." : "No sales or pours are recorded at this venue yet."}</p> : !rows.length ? <p className="text-control">Nothing matches this filter.</p> : <div className="space-y-sm">{rows.map(row=><EvidenceRow key={row.key} row={row} names={names} period={workspace.period}/>)}</div>}
    {filter !== "all" && <PressButton onClick={()=>setFilter("all")}>Clear filters</PressButton>}
    <p className="text-control text-grey">Voids and refunds stay in the sales history. This view can’t tell which version of a till record is the latest.</p>
  </section>;
}
