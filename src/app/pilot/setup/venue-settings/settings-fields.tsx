"use client";

import { useMemo } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { costCurrencySchema } from "@/domains/pilot/receiving/cost";
import { currencyCanBeCleared, currencyChoices, type VenueSettingsView } from "@/domains/pilot/venue-settings/contract";
import type { VenueSettingsValues } from "@/domains/pilot/venue-settings/save-request";
import { deviceTimeZone, timeInZone, timeZoneLabel, venueTimeZones } from "@/domains/pilot/venue-settings/time-zones";
import { INPUT } from "../setup-api";
import { CURRENCY_NAMES, FIELD_NAMES, hourLabel, listWords, NOT_SET } from "./settings-words";

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const HINT = "mt-2xs block text-caption text-ink-soft";

type Props = { stored: VenueSettingsView; values: VenueSettingsValues; disabled: boolean; onEdit: (change: Partial<VenueSettingsValues>) => void };

/** The three choices. Each can be "Not set"; the device's own time zone is only offered, never filled in. */
export function SettingsFields({ stored, values, disabled, onEdit }: Props) {
  const device = useMemo(() => deviceTimeZone(), []);
  const regions = useMemo(() => {
    const groups = new Map<string, string[]>();
    for (const zone of venueTimeZones(stored.timeZone)) {
      const region = zone.slice(0, zone.indexOf("/"));
      groups.set(region, [...groups.get(region) ?? [], zone]);
    }
    return [...groups];
  }, [stored.timeZone]);
  const recorded = stored.recordedCurrencies ?? [];
  const allowed = currencyChoices(stored.currency, recorded);
  const there = values.timeZone === null ? null : timeInZone(values.timeZone, new Date());

  return (
    <>
      <div>
        <label className="block text-control">{FIELD_NAMES.timeZone}
          <SelectField className={INPUT} value={values.timeZone ?? ""} disabled={disabled} aria-describedby="venue-time-zone-hint" onChange={(event) => onEdit({ timeZone: event.target.value || null })}>
            <option value="">{NOT_SET}</option>
            {regions.map(([region, zones]) => <optgroup key={region} label={region}>{zones.map((zone) => <option key={zone} value={zone}>{timeZoneLabel(zone)}</option>)}</optgroup>)}
          </SelectField>
        </label>
        <p id="venue-time-zone-hint" className={HINT}>{there ? `It is ${there} there now.` : "Choose the place whose clock the venue follows."}</p>
        {values.timeZone === null && device ? (
          <div className="mt-sm flex flex-wrap items-center gap-sm">
            <p className="text-control">This device is set to {timeZoneLabel(device)}. Is the venue there too?</p>
            <PressButton size="sm" disabled={disabled} onClick={() => onEdit({ timeZone: device })}>Use {timeZoneLabel(device)}</PressButton>
          </div>
        ) : null}
      </div>
      <div>
        <label className="block text-control">{FIELD_NAMES.dayStartHour}
        <SelectField className={INPUT} value={values.dayStartHour ?? ""} disabled={disabled} aria-describedby="venue-day-start-hint" onChange={(event) => onEdit({ dayStartHour: event.target.value === "" ? null : Number(event.target.value) })}>
          <option value="">{NOT_SET}</option>
          {HOURS.map((hour) => <option key={hour} value={hour}>{hourLabel(hour)}</option>)}
        </SelectField></label>
        <p id="venue-day-start-hint" className={HINT}>If service runs past midnight, choose a morning hour, so the late part stays with the evening before.</p>
      </div>
      <div>
        <label className="block text-control">{FIELD_NAMES.currency}
        <SelectField className={INPUT} value={values.currency ?? ""} disabled={disabled} aria-describedby="venue-currency-hint"
          onChange={(event) => onEdit({ currency: costCurrencySchema.nullable().parse(event.target.value || null) })}>
          <option value="" disabled={!currencyCanBeCleared(stored.currency, recorded)}>{NOT_SET}</option>
          {costCurrencySchema.options.map((code) => <option key={code} value={code} disabled={!allowed.includes(code)}>{CURRENCY_NAMES[code]}</option>)}
        </SelectField></label>
        <p id="venue-currency-hint" className={HINT}>{currencyHint(recorded, allowed)}</p>
      </div>
    </>
  );
}

function currencyHint(recorded: readonly string[], allowed: readonly string[]): string {
  if (recorded.length === 0) return "Once a price or cost is recorded, the currency can’t be changed to another one.";
  const start = `Prices or costs at this venue are already recorded in ${listWords(recorded)}`;
  return allowed.length === 0 ? `${start}, which can’t be chosen here.` : `${start}, so only ${listWords(allowed)} can be chosen.`;
}
