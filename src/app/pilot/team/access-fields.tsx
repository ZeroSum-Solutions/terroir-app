"use client";

import { ROLE_DESCRIPTIONS, ROLE_LABELS, type AccessRole, type TeamList } from "@/domains/setup/onboarding-contract";
import { SelectField } from "@/components/terroir-ui/select-field";
import { INPUT } from "../setup/setup-api";

export const ROLES: AccessRole[] = ["server", "receiver", "manager", "owner"];

/**
 * Role and venue choices. Owners cover every venue, so the venue choice is hidden for them. `fixedVenue` names the
 * venue an existing venue access stays at: changing it here changes the role there, never adds another venue.
 */
export function AccessFields({ idPrefix, role, venueId, venues, disabled, onChange, fixedVenue }: {
  idPrefix: string;
  role: AccessRole;
  venueId: string;
  venues: TeamList["venues"];
  disabled: boolean;
  onChange: (change: { role?: AccessRole; venueId?: string }) => void;
  fixedVenue?: string;
}) {
  return (
    <>
      <fieldset className="grid gap-xs" disabled={disabled}>
        <legend className="text-control">Access</legend>
        {ROLES.map((option) => (
          <label key={option} htmlFor={`${idPrefix}-${option}`} className="grid min-h-11 grid-cols-[auto_1fr] items-start gap-x-sm rounded-card border border-rule p-sm text-control has-[:checked]:border-mark">
            <input id={`${idPrefix}-${option}`} type="radio" name={`${idPrefix}-role`} className="row-span-2 mt-1 size-5" checked={role === option} onChange={() => onChange({ role: option })} />
            <span className="font-medium">{ROLE_LABELS[option]}</span>
            <span className="text-ink-soft">{ROLE_DESCRIPTIONS[option]}</span>
          </label>
        ))}
      </fieldset>
      {role === "owner" ? null : fixedVenue !== undefined ? <p className="text-control">At <span className="font-medium break-words">{fixedVenue}</span>. To give access at another venue, use the form above.</p> : (
        <label className="block text-control">Venue
          <SelectField className={INPUT} value={venueId} disabled={disabled} onChange={(event) => onChange({ venueId: event.target.value })}>
            {venueId === "" ? <option value="" disabled>Choose a venue</option> : null}
            {venues.map((venue) => <option key={venue.venueId} value={venue.venueId}>{venue.venueName}</option>)}
          </SelectField>
        </label>
      )}
    </>
  );
}
