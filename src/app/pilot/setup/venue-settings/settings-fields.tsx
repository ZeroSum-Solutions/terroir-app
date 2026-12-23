"use client";

import { useEffect, useMemo, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { costCurrencySchema } from "@/domains/pilot/receiving/cost";
import { currencyCanBeCleared, currencyChoices } from "@/domains/pilot/venue-settings/contract";
import type { VenueSettingsValues } from "@/domains/pilot/venue-settings/save-request";
import { deviceTimeZone, timeInZone, timeZoneLabel, venueTimeZones } from "@/domains/pilot/venue-settings/time-zones";
import { INPUT } from "../setup-api";
import { CURRENCY_NAMES, FIELD_NAMES, listWords, NOT_SET } from "./settings-words";

const HINT = "mt-2xs block text-caption text-ink-soft";

type Props = {
  /** The stored settings the person is changing. */
  stored: VenueSettingsValues;
  /** Currencies of the amounts recorded at the venue, as last read. */
  recorded: readonly string[];
  values: VenueSettingsValues; disabled: boolean; onEdit: (change: Partial<VenueSettingsValues>) => void;
};

/** Whether the chosen currency is one the server would take. What is already stored is never in the way. */
export function currencyFits(stored: VenueSettingsValues, recorded: readonly string[], chosen: VenueSettingsValues["currency"]): boolean {
  if (chosen === stored.currency) return true;
  return chosen === null ? currencyCanBeCleared(stored.currency, recorded) : currencyChoices(stored.currency, recorded).includes(chosen);
}

/** The choices. Each can be "Not set"; the device's own time zone is only offered, never filled in. */
export function SettingsFields({ stored, recorded, values, disabled, onEdit }: Props) {
  const now = useMinute();
  const device = useMemo(() => deviceTimeZone(), []);
  const regions = useMemo(() => {
    const groups = new Map<string, string[]>();
    for (const zone of venueTimeZones(stored.timeZone)) {
      const region = zone.slice(0, zone.indexOf("/"));
      groups.set(region, [...groups.get(region) ?? [], zone]);
    }
    return [...groups];
  }, [stored.timeZone]);
  const allowed = currencyChoices(stored.currency, recorded);
  const there = values.timeZone === null ? null : timeInZone(values.timeZone, now);
  const fits = currencyFits(stored, recorded, values.currency);

  return (
    <>
      <div>
        <label className="block text-control">{FIELD_NAMES.timeZone}
          <SelectField className={INPUT} value={values.timeZone ?? ""} disabled={disabled} aria-describedby="venue-time-zone-hint" onChange={(event) => onEdit({ timeZone: event.target.value || null })}>
            <option value="">{NOT_SET}</option>
            {regions.map(([region, zones]) => <optgroup key={region} label={region}>{zones.map((zone) => <option key={zone} value={zone}>{timeZoneLabel(zone)}</option>)}</optgroup>)}
          </SelectField>
        </label>
        <p id="venue-time-zone-hint" className={HINT}>{values.timeZone === null ? "Choose the place whose clock the venue follows." : there ? `It is ${there} there now.` : "This device can’t show the time there."}</p>
        {values.timeZone === null && device ? (
          <div className="mt-sm flex flex-wrap items-center gap-sm">
            <p className="text-control">This device is set to {timeZoneLabel(device)}. Is the venue there too?</p>
            <PressButton size="sm" disabled={disabled} onClick={() => onEdit({ timeZone: device })}>Use {timeZoneLabel(device)}</PressButton>
          </div>
        ) : null}
      </div>
      <div>
        <label className="block text-control">{FIELD_NAMES.currency}
        <SelectField className={INPUT} value={values.currency ?? ""} disabled={disabled} aria-describedby="venue-currency-hint" aria-invalid={!fits}
          onChange={(event) => onEdit({ currency: costCurrencySchema.nullable().parse(event.target.value || null) })}>
          <option value="" disabled={!currencyCanBeCleared(stored.currency, recorded)}>{NOT_SET}</option>
          {costCurrencySchema.options.map((code) => <option key={code} value={code} disabled={!allowed.includes(code)}>{CURRENCY_NAMES[code]}</option>)}
        </SelectField></label>
        <p id="venue-currency-hint" className={HINT}>{currencyHint(stored.currency, recorded, allowed)}</p>
        {fits ? null : <p className="mt-2xs text-control text-risk-ink">{values.currency ? `${values.currency} can’t be chosen here.` : "The currency can’t go back to not set."} Choose another currency or undo your changes.</p>}
      </div>
    </>
  );
}

function currencyHint(current: string | null, recorded: readonly string[], allowed: readonly string[]): string {
  if (recorded.length === 0) return "Once a price or cost is recorded or ready to be recorded here, the currency can’t be changed to a different one.";
  const inUse = listWords(recorded);
  if (current !== null && !recorded.every((code) => code === current)) {
    // The one correction there is: a venue set to the wrong currency can move to the one its amounts are all in.
    const start = `Prices or costs here are recorded in ${inUse}, but the venue is set to ${current}.`;
    const match = recorded.length === 1 ? allowed.find((code) => code === recorded[0]) : undefined;
    return match ? `${start} You can change it to ${match} to match. No amount is converted.` : `${start} It can’t be changed here.`;
  }
  const start = `Prices or costs here are recorded in ${inUse} or ready to be`;
  return allowed.length === 0 ? `${start}, which can’t be chosen here.` : `${start}, so only ${listWords(allowed)} can be chosen.`;
}

/** The time now, renewed as each minute starts and when the person comes back to the page. */
function useMinute(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer = 0;
    const wait = () => { timer = window.setTimeout(tick, 60_000 - Date.now() % 60_000); };
    const tick = () => { window.clearTimeout(timer); setNow(new Date()); wait(); };
    const back = () => { if (document.visibilityState === "visible") tick(); };
    wait();
    document.addEventListener("visibilitychange", back);
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange", back); };
  }, []);
  return now;
}
