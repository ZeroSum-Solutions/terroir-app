"use client";
import { useState } from "react";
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
    <p className="text-control text-grey">{period.shortened ? "There were too many for the usual 45 days, so fewer days are shown. " : ""}Records from other dates are kept. One appears here only when it belongs with a sale or pour on these dates, or is a pour that was undone on them. Older dates overlap these by {POS_OVERLAP_HOURS} hours when they fit, so a sale and a pour close together can be matched.</p>
    {period.noOverlap && <p className="text-control">There were too many records to repeat {POS_OVERLAP_HOURS} hours of the newer dates here. A sale and its pour on either side of {readableTime(period.to)} may not be shown together.</p>}
    <div className="flex flex-wrap gap-sm">
      <PressButton tone="secondary" disabled={disabled} onClick={() => onChoose(olderPosUntil(period))}>Show older sales</PressButton>
      {!period.latest && <PressButton tone="secondary" disabled={disabled} onClick={() => onChoose(null)}>Show the latest sales</PressButton>}
    </div>
  </section>;
}

/** The day before, in this device's own time. A day that isn't over is part of the latest sales. */
function lastFullDay(now: Date) {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  return [String(day.getFullYear()).padStart(4, "0"), String(day.getMonth() + 1).padStart(2, "0"), String(day.getDate()).padStart(2, "0")].join("-");
}
/** Reaches older sales when the dates next to them hold too many records to show. */
export function PosEndDate({ disabled, onChoose }: { disabled: boolean; onChoose: (until: string) => void }) {
  const [day, setDay] = useState("");
  const [year, month, date] = day.split("-").map(Number);
  // Midnight at the end of the chosen day, so the whole day is included.
  const end = new Date(year, month - 1, date + 1);
  const last = lastFullDay(new Date()), ready = /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= "2000-01-01" && day <= last;
  return <div className="mt-sm space-y-xs">
    <label className="block text-control">Show sales up to the end of this day
      <input aria-label="Show sales up to the end of this day" type="date" min="2000-01-01" max={last} value={day} disabled={disabled} onChange={e => setDay(e.target.value)} className="mt-xs min-h-12 w-full rounded-[14px] border border-edge bg-surface px-sm py-xs text-base focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled" />
    </label>
    <PressButton tone="secondary" disabled={disabled || !ready} onClick={() => onChoose(end.toISOString())}>Show sales up to this day</PressButton>
  </div>;
}
