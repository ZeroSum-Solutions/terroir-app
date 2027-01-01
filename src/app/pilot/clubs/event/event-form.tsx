"use client";

import { useMemo, useState } from "react";

import { CLUB_AREA_MAX, EVENT_ADDRESS_MAX, EVENT_SEATS_MAX, eventAudienceSchema, eventsCommandSchema, type EventAudience } from "@/domains/pilot/clubs/port";
import { deviceTimeZone, timeZoneLabel, venueTimeZones } from "@/domains/pilot/venue-settings/time-zones";

import { TextField, type Problems } from "../../people/form-parts";
import type { Read } from "../clubs-api";
import { cleanWords, keptWords } from "../club/kept-words";
import { lengthWords } from "../events-words";
import { ChoiceField, ChoiceList, HIDDEN_CHARACTER, TextArea } from "../form-fields";
import { SentForm, type FormFrame } from "../sent-form";
import { isEventChange, type EventChange } from "../use-clubs-command";

const TITLE_MAX = 100, ABOUT_MAX = 2000, LENGTHS = [30, 60, 90, 120, 150, 180, 240, 300, 360, 480, 720, 1440];
const AUDIENCE: Record<EventAudience, [title: string, about: string]> = {
  everyone: ["Everyone who can see the club", "Only people who are in the club can come."],
  club: ["Only people in the club", "Nobody else learns that there is a tasting."],
};

type Event = Read<"event">;
/** The club that plans it, and where it is, to start with. */
type Club = { clubId: string; area: string | null };
const minutesOf = ({ startsAt, endsAt }: Event["time"]) => Math.round((Date.parse(endsAt) - Date.parse(startsAt)) / 60_000);
/** What is stored, as the form shows it. */
const storedWords = (event: Event | null, club: Club | null) => ({
  title: event?.title ?? "", about: event?.about ?? "", startsLocal: event?.time.startsLocal ?? "", timeZone: event?.time.timeZone ?? deviceTimeZone() ?? "", minutes: String(event ? minutesOf(event.time) : 120),
  area: (event ?? club)?.area ?? "", address: event?.address ?? "", seats: event?.seats?.toString() ?? "", audience: event?.audience ?? ("everyone" as EventAudience), blind: event?.blind ? "on" : "",
});
const slotOf = (of: { eventId: string } | { clubId: string }) => ("eventId" in of ? `event:${of.eventId}` : `event:new:${of.clubId}`);
/** Whether words were typed in this form before, and not saved. */
export const hasKeptEvent = (accountId: string, eventId: string) => keptWords(accountId, slotOf({ eventId }), Object.keys(storedWords(null, null))) !== null;

/** Plans a tasting of a club, or changes one. */
export function EventForm({ accountId, of, ...frame }: FormFrame<EventChange> & { accountId: string; /** The tasting as it was opened, or the club for a new one. */ of: Event | Club }) {
  const event = "eventId" in of ? of : null, [stored] = useState(() => storedWords(event, event ? null : of));
  const [problems, setProblems] = useState<Problems>({});
  const regions = useMemo(() => {
    const byRegion = new Map<string, string[]>();
    for (const zone of venueTimeZones(event?.time.timeZone)) {
      const region = zone.slice(0, zone.indexOf("/"));
      byRegion.set(region, [...(byRegion.get(region) ?? []), zone]);
    }
    return [...byRegion];
  }, [event]);
  const lengths = LENGTHS.includes(Number(stored.minutes)) ? LENGTHS : [...LENGTHS, Number(stored.minutes)].sort((one, other) => one - other);

  function read(words: typeof stored): EventChange | null {
    const { title, about, area, address, seats, blind, startsLocal, minutes, ...rest } = cleanWords(words);
    const details = { ...rest, title, about: about || null, area: area || null, address: address || null, seats: seats === "" ? null : Number(seats), blind: blind === "on", startsLocal: startsLocal.slice(0, 16), minutes: Number(minutes) };
    const { success, data: command, error } = eventsCommandSchema.safeParse(
      event ? { kind: "save_event", eventId: event.eventId, expectedVersion: event.eventVersion, ...details } : { kind: "plan_event", clubId: of.clubId, ...details },
    );
    const wrong = new Set(error?.issues.map(({ path }) => path[0])), hidden = (name: string) => (wrong.has(name) ? HIDDEN_CHARACTER : null);
    setProblems({
      title: title === "" ? "Give the tasting a name." : hidden("title"), about: hidden("about"), area: hidden("area"), address: hidden("address"),
      startsLocal: wrong.has("startsLocal") ? "Choose the day and the time." : null, timeZone: wrong.has("timeZone") ? "Choose the place whose clock that is." : null,
      seats: wrong.has("seats") ? `Type a number from 1 to ${EVENT_SEATS_MAX}, or leave it empty.` : null,
    });
    return success && isEventChange(command) ? command : null;
  }

  return (
    <SentForm
      {...frame} accountId={accountId} slot={slotOf(of)} stored={stored} version={event?.eventVersion ?? null} noun="tasting" start="Plan the tasting"
      read={read} problems={problems} spoken={["title", "startsLocal", "timeZone", "seats", "area", "address", "about"]}
    >
      {(locked) => {
        const field = { id: "event", disabled: locked, problems };
        return (
          <>
            {event ? <p className="text-control">If you change the time or the place, everyone who is coming or waits gets a notice.</p> : null}
            <TextField {...field} name="title" label="Name of the tasting" maxLength={TITLE_MAX} defaultValue={stored.title} dir="auto" autoCapitalize="sentences" autoComplete="off" />
            <TextField {...field} name="startsLocal" type="datetime-local" label="When does it start?" hint="As the clock shows it where the tasting is." defaultValue={stored.startsLocal} autoComplete="off" />
            <ChoiceList {...field} name="timeZone" label="Whose clock is that?" hint="The nearest big town in the same time zone." defaultValue={stored.timeZone}>
              <option value="">Choose a place</option>
              {regions.map(([region, zones]) => <optgroup key={region} label={region}>{zones.map((zone) => <option key={zone} value={zone}>{timeZoneLabel(zone)}</option>)}</optgroup>)}
            </ChoiceList>
            <ChoiceList {...field} name="minutes" label="How long is it?" defaultValue={stored.minutes}>{lengths.map((minutes) => <option key={minutes} value={minutes}>{lengthWords(minutes)}</option>)}</ChoiceList>
            <TextField {...field} name="seats" label="Seats (optional)" hint="Leave it empty for no limit. Your own seat counts too, once you say that you’re coming." inputMode="numeric" maxLength={3} defaultValue={stored.seats} autoComplete="off" />
            <TextField {...field} name="area" label="Town or region (optional)" hint="Everyone who sees the tasting sees this. Don’t write a street address." maxLength={CLUB_AREA_MAX} defaultValue={stored.area} dir="auto" autoCapitalize="words" autoComplete="off" />
            <TextArea {...field} name="address" label="Address (optional)" hint="Only organisers and people who have a seat see this." rows={3} maxLength={EVENT_ADDRESS_MAX} defaultValue={stored.address} />
            <TextArea {...field} name="about" label="What is it about? (optional)" maxLength={ABOUT_MAX} defaultValue={stored.about} />
            <ChoiceField name="audience" legend="Who can see it?" options={eventAudienceSchema.options} chosen={stored.audience} disabled={locked}>{(audience) => AUDIENCE[audience]}</ChoiceField>
            <label className="grid min-h-11 grid-cols-[auto_1fr] items-start gap-x-sm text-control">
              <input type="checkbox" name="blind" value="on" defaultChecked={stored.blind === "on"} disabled={locked} className="row-span-2 mt-1 size-5 accent-mark focus-ring" />
              <span className="font-medium">A blind tasting</span>
              <span className="text-ink-soft">Each wine that you add is covered for everybody but organisers, until you show it.{event ? " Wines that are on the list stay as they are." : ""}</span>
            </label>
          </>
        );
      }}
    </SentForm>
  );
}
