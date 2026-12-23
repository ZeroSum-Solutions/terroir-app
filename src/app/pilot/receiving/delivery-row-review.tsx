"use client";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { deliveryDeltas, deliveryIssues, dispositionSchema, wholeCount } from "@/domains/pilot/receiving/delivery-review";
import type { useDeliveryReview } from "./use-delivery-review";
import { INPUT } from "./receiving-styles";
function againstOrder(difference: number): string {
  return difference === 0 ? "as ordered" : `${Math.abs(difference)} ${difference > 0 ? "more" : "fewer"} than ordered`;
}
export function DeliveryRowReview({ delivery, disabled }: { delivery: ReturnType<typeof useDeliveryReview>; disabled: boolean }) {
  const row = delivery.row; if (!row) return <p role="status" className="text-control text-grey">Choose a row of the delivery list first.</p>;
  const locked = disabled || row.status !== "review", deltas = deliveryDeltas(row), issues = deliveryIssues(row);
  const listed = delivery.draft?.kind === "csv", untouched = !row.planned && !row.arrived && !row.excluded;
  const allArrived = untouched && row.disposition === "none" && Number(wholeCount(row.accepted)) > 0 ? row.accepted : null;
  return <fieldset className="space-y-md rounded-card border border-rule p-md" disabled={locked}>
    <legend className="px-xs text-control font-medium">What arrived{listed ? ` · row ${row.sourceRow}` : ""}</legend>
    {listed || !row.candidate ? <p className="break-words text-body-sm text-grey">{row.sourceProduct || row.product}</p> : null}
    {delivery.doubt(row) ? <p className="break-words text-body-sm text-risk-ink">Check this count against the delivery before you go on. {delivery.doubt(row)}</p> : null}
    {row.legacyReview ? <p className="text-body-sm text-grey">Count entered earlier: {row.legacyReview.packageCount}. Enter what was ordered and what arrived.</p> : null}
    {allArrived && !locked ? <PressButton onClick={() => delivery.edit({ planned: allArrived, arrived: allArrived, excluded: "0" })}>All {allArrived} arrived as ordered</PressButton> : null}
    {([ ["planned", "Ordered"], ["arrived", "Arrived"], ["excluded", "Turned away"] ] as const).map(([field, label]) => <label className="block text-control font-medium" key={field} htmlFor={`delivery-${field}`}>{label}<input id={`delivery-${field}`} className={INPUT} type="text" inputMode="numeric" maxLength={10} value={row[field]} onChange={event => delivery.edit({ [field]: event.target.value })} /></label>)}
    {deltas.arrivedMinusPlanned !== null && deltas.acceptedMinusPlanned !== null ? <p className="text-body-sm text-grey">Arrived: {againstOrder(deltas.arrivedMinusPlanned)}. Accepted: {againstOrder(deltas.acceptedMinusPlanned)}.</p> : null}
    {listed && row.candidate ? <p className="break-words text-body-sm text-grey">Matched to {row.candidate.producerName} {row.candidate.wineName} · {row.candidate.volumeMl} ml each.</p> : null}
    <label className="block text-control font-medium" htmlFor="delivery-disposition">If anything differs<SelectField id="delivery-disposition" className={INPUT} value={row.disposition} onChange={event => {
      const disposition = dispositionSchema.parse(event.target.value);
      // The ordered wine is gone now, and this part of the form with it: the next step is to find the wine that came.
      if (delivery.edit({ disposition }) && disposition === "substitution" && row.disposition !== "substitution") document.getElementById("receiving-query")?.focus();
    }}>
      <option value="none">Nothing differs</option><option value="delivery_difference">Different from the order</option><option value="excluded">Turned away</option><option value="damage">Damaged</option><option value="substitution">Substituted · choose the wine that came</option>
    </SelectField></label>
    <label className="block text-control font-medium" htmlFor="delivery-note">Why it differs<input id="delivery-note" className={INPUT} maxLength={400} value={row.note} onChange={event => delivery.edit({ note: event.target.value })} /></label>
    {row.status === "legacy_pending" ? <p role="status" className="text-body-sm text-grey">An earlier save is kept as it was. Send it again with the same numbers; what was ordered and arrived stays unknown.</p>
      : <>{issues.length > 0 ? <div className={`text-body-sm ${untouched ? "text-grey" : "text-risk-ink"}`}><p className="font-medium">Still to do</p><ul className="mt-xs space-y-xs" aria-label="Still to do">{issues.map(issue => <li key={issue}>{issue}</li>)}</ul></div> : null}
      <PressButton disabled={locked || issues.length > 0} onClick={() => delivery.confirm()}>{row.confirmedRevision === row.revision ? "Numbers checked" : "These numbers are right"}</PressButton></>}
    <p className="text-body-sm text-grey">Only what you accept goes into stock. What you turn away adds nothing and creates no return.</p>
  </fieldset>;
}
