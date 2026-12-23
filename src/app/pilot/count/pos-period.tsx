"use client";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { PosPeriod } from "@/domains/pilot/pos/contract";
import { olderPosUntil, POS_OVERLAP_HOURS } from "@/domains/pilot/pos/period";
import { readableTime } from "../service/service-words";

/** Says which dates are on screen and lets a person step back to older ones. */
export function PosPeriodChoice({ period, loading, disabled, onChoose }: { period: PosPeriod; loading: boolean; disabled: boolean; onChoose: (until: string | null) => void }) {
  return <section aria-label="Dates shown" className="space-y-xs">
    <p role="status" className="text-control">{loading ? "Loading those sales and pours…" : period.latest
      ? `Showing sales and pours since ${readableTime(period.from)}.`
      : `Showing sales and pours from ${readableTime(period.from)} to ${readableTime(period.to)}.`}</p>
    <p className="text-control text-grey">{period.shortened ? "There were too many for the usual 45 days, so fewer days are shown. " : ""}Records from other dates are kept. One appears here only when it belongs with a sale or pour on these dates. Older dates overlap these by {POS_OVERLAP_HOURS} hours when they fit, so a sale and a pour close together can be matched.</p>
    {period.noOverlap && <p className="text-control">There were too many records to repeat {POS_OVERLAP_HOURS} hours of the newer dates here. A sale and its pour on either side of {readableTime(period.to)} may not be shown together.</p>}
    <div className="flex flex-wrap gap-sm">
      <PressButton tone="secondary" disabled={disabled} onClick={() => onChoose(olderPosUntil(period))}>Show older sales</PressButton>
      {!period.latest && <PressButton tone="secondary" disabled={disabled} onClick={() => onChoose(null)}>Show the latest sales</PressButton>}
    </div>
  </section>;
}
