"use client";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { deliveryDeltas, deliveryIssues, dispositionSchema } from "@/domains/pilot/receiving/delivery-review";
import type { useDeliveryReview } from "./use-delivery-review";
import { INPUT } from "./receiving-styles";
export function DeliveryRowReview({ delivery, disabled }: { delivery: ReturnType<typeof useDeliveryReview>; disabled: boolean }) {
  const row = delivery.row; if (!row) return <p role="status" className="text-control text-grey">Select and review the source delivery row first.</p>;
  const locked = disabled || row.status !== "review", deltas = deliveryDeltas(row), issues = deliveryIssues(row);
  return <fieldset className="space-y-md rounded-card border border-rule p-md" disabled={locked}>
    <legend className="px-xs text-control font-medium">What arrived · row {row.sourceRow}</legend>
    <p className="break-words text-body-sm text-grey">{row.sourceProduct || row.product}</p>
    {row.legacyReview ? <p className="text-body-sm text-grey">Count entered earlier: {row.legacyReview.packageCount}. Enter what was ordered and what arrived.</p> : null}
    {([ ["planned", "Ordered"], ["arrived", "Arrived"], ["excluded", "Turned away"] ] as const).map(([field, label]) => <label className="block text-control font-medium" key={field} htmlFor={`delivery-${field}`}>{label}<input id={`delivery-${field}`} className={INPUT} type="text" inputMode="numeric" maxLength={10} value={row[field]} onChange={event => delivery.edit({ [field]: event.target.value })} /></label>)}
    <p className="text-body-sm text-grey">Accepted: {row.accepted || "not checked"} · arrived against the order: {deltas.arrivedMinusPlanned ?? "unknown"} · accepted against the order: {deltas.acceptedMinusPlanned ?? "unknown"}.</p>
    {row.candidate ? <p className="break-words text-body-sm text-grey">Matched to {row.candidate.producerName} {row.candidate.wineName} · {row.candidate.volumeMl} ml each.</p> : null}
    <label className="block text-control font-medium" htmlFor="delivery-disposition">If anything differs<SelectField id="delivery-disposition" className={INPUT} value={row.disposition} onChange={event => delivery.edit({ disposition: dispositionSchema.parse(event.target.value) })}>
      <option value="none">Nothing differs</option><option value="delivery_difference">Different from the order</option><option value="excluded">Turned away</option><option value="damage">Damaged</option><option value="substitution">Substituted · choose the wine that came</option>
    </SelectField></label>
    <label className="block text-control font-medium" htmlFor="delivery-note">Why it differs<input id="delivery-note" className={INPUT} maxLength={400} value={row.note} onChange={event => delivery.edit({ note: event.target.value })} /></label>
    {row.status === "legacy_pending" ? <p role="status" className="text-body-sm text-grey">An earlier save is kept as it was. Send it again with the same numbers; what was ordered and arrived stays unknown.</p>
      : <><ul className="space-y-xs text-body-sm text-risk-ink" aria-label="Delivery review issues">{issues.map(issue => <li key={issue}>{issue}</li>)}</ul>
      <PressButton disabled={locked || issues.length > 0} onClick={() => delivery.confirm()}>{row.confirmedRevision === row.revision ? "Numbers checked" : "These numbers are right"}</PressButton></>}
    <p className="text-body-sm text-grey">Only what you accept goes into stock. What you turn away adds nothing and creates no return.</p>
  </fieldset>;
}
