"use client";
import { PressButton } from "@/components/terroir-ui/press-button";
import { deliveryDeltas, deliveryIssues, dispositionSchema } from "@/domains/pilot/receiving/delivery-review";
import type { useDeliveryReview } from "./use-delivery-review";
import { INPUT } from "./receiving-styles";
export function DeliveryRowReview({ delivery, disabled }: { delivery: ReturnType<typeof useDeliveryReview>; disabled: boolean }) {
  const row = delivery.row; if (!row) return <p role="status" className="text-control text-grey">Select and review the source delivery row first.</p>;
  const locked = disabled || row.status !== "review", deltas = deliveryDeltas(row), issues = deliveryIssues(row);
  return <fieldset className="space-y-md rounded-card border border-rule p-md" disabled={locked}>
    <legend className="px-xs text-control font-medium">What arrived · source row {row.sourceRow}</legend>
    <p className="break-words text-body-sm text-grey">{row.sourceProduct || row.product}</p>
    {row.legacyReview ? <p className="text-body-sm text-grey">Legacy entered count: {row.legacyReview.packageCount}. Planned and arrived counts need explicit review.</p> : null}
    {([ ["planned", "Planned packages"], ["arrived", "Arrived packages"], ["excluded", "Excluded packages"] ] as const).map(([field, label]) => <label className="block text-control font-medium" key={field} htmlFor={`delivery-${field}`}>{label}<input id={`delivery-${field}`} className={INPUT} type="text" inputMode="numeric" maxLength={10} value={row[field]} onChange={event => delivery.edit({ [field]: event.target.value })} /></label>)}
    <p className="text-body-sm text-grey">Accepted packages: {row.accepted || "not reviewed"} · Arrived minus planned: {deltas.arrivedMinusPlanned ?? "unknown"} packages · Accepted minus planned: {deltas.acceptedMinusPlanned ?? "unknown"} packages.</p>
    {row.candidate ? <p className="break-all text-body-sm text-grey">Reviewed package {row.candidate.packageId} · approval {row.candidate.approvalId} · {row.candidate.volumeMl} ml each.</p> : null}
    <label className="block text-control font-medium" htmlFor="delivery-disposition">Discrepancy disposition<select id="delivery-disposition" className={INPUT} value={row.disposition} onChange={event => delivery.edit({ disposition: dispositionSchema.parse(event.target.value) })}>
      <option value="none">No discrepancy</option><option value="delivery_difference">Delivery difference</option><option value="excluded">Excluded</option><option value="damage">Damage reported</option><option value="substitution">Substitution · reviewed approved package required</option>
    </select></label>
    <label className="block text-control font-medium" htmlFor="delivery-note">Exclusion, damage or substitution reason<input id="delivery-note" className={INPUT} maxLength={400} value={row.note} onChange={event => delivery.edit({ note: event.target.value })} /></label>
    {row.status === "legacy_pending" ? <p role="status" className="text-body-sm text-grey">Legacy request retained unchanged. Retry its exact saved quantities; planned and arrived history remains unknown.</p>
      : <><ul className="space-y-xs text-body-sm text-risk-ink" aria-label="Delivery review issues">{issues.map(issue => <li key={issue}>{issue}</li>)}</ul>
      <PressButton disabled={locked || issues.length > 0} onClick={() => delivery.confirm()}>{row.confirmedRevision === row.revision ? "Delivery row reviewed" : "Confirm delivery comparison"}</PressButton></>}
    <p className="text-body-sm text-grey">Only accepted packages can become a receipt. Excluded packages create no stock, return or adjustment.</p>
  </fieldset>;
}
