import type { SeeFacts } from "@/domains/pilot/safety/port";
import { venueClock } from "@/domains/pilot/sales/source/local-time";

import type { EventAction, EventAudience, EventTime, Seat } from "./events";
import { canSeeClub, CLUB_REPORT_DAYS, isIn, type ClubFacts, type Standing } from "./rules";

/** The tasting rules as plain functions. The database applies the same ones, and the fake calls these. */

/** What the tasting itself says. `hidden`: a moderator hid it or its club. `started` and `ended` compare its times with now. */
export type EventFacts = { audience: EventAudience; cancelled: boolean; hidden: boolean; started: boolean; ended: boolean };
/** `kept_out`: an organiser keeps this person out of this tasting. They are told `none`. An organiser is never kept out. */
export type SeatNow = Seat | "kept_out";

/** The tasting's own rule for `can_see`. It opens for whoever can see the club, and with the audience `club` only for those who are in it. */
export function canSeeEvent(club: ClubFacts, event: EventFacts, viewer: SeeFacts["viewer"], place: Standing["place"]): boolean {
  return !event.hidden && canSeeClub(club, viewer, place) && (event.audience === "everyone" || (viewer === "member" && isIn(place)));
}

/**
 * Who may report a tasting: whoever can see it, and as for the club for 30 days somebody whose place another person ended, when a place
 * like that opens it. A request never opened anything. `shutOut` is null when nobody ended one.
 */
export function canReportEvent(club: ClubFacts, event: EventFacts, viewer: SeeFacts["viewer"], place: Standing["place"], shutOut: { place: Standing["place"]; days: number } | null): boolean {
  if (viewer !== "member" || event.hidden) return false;
  return canSeeEvent(club, event, viewer, place)
    || (shutOut !== null && shutOut.days < CLUB_REPORT_DAYS && (isIn(shutOut.place) || (shutOut.place === "invited" && event.audience === "everyone")));
}

/** Organisers read the address, and so do people who are going, until the end. Nobody reads the one of a cancelled tasting. */
export function canReadAddress(event: EventFacts, place: Standing["place"], seat: SeatNow): boolean {
  return !event.hidden && !event.cancelled && (place === "organiser" || (place === "member" && seat === "going" && !event.ended));
}

/** Organisers and people who are going see who is going. Only organisers see who waits and who is kept out. */
export function canReadGuests(event: EventFacts, place: Standing["place"], seat: SeatNow, list: "going" | "waiting" | "kept_out"): boolean {
  return !event.hidden && (place === "organiser" || (list === "going" && place === "member" && seat === "going"));
}

/** Whether a reader can keep this person out of a tasting, or let them answer again: an organiser can, about a member, until the club is closed. */
export function canKeepOut(club: ClubFacts, place: Standing["place"], theirs: Standing["place"]): boolean {
  return place === "organiser" && theirs === "member" && !club.closed;
}

/** Where people compare what they tasted: organisers and people who are going, once it has started. Nobody writes a note after a cancel (`eventActions`). */
export function takesPart(event: EventFacts, place: Standing["place"], seat: SeatNow): boolean {
  return !event.hidden && event.started && (place === "organiser" || (place === "member" && seat === "going"));
}

type NoteFacts = { mine: boolean; /** The wine is shown. */ shown: boolean };
/** A note's own rule for `can_see`, before blocks and the like. Nobody else's note is read before the wine is shown: it could tell what is in the glass. */
export function canReadNote({ mine, shown }: NoteFacts, event: EventFacts, place: Standing["place"], seat: SeatNow): boolean {
  return mine || (shown && takesPart(event, place, seat));
}

/**
 * Who may report a note: whoever can read it, and for 30 days somebody who took part until another person ended their place in the club, or an
 * organiser kept them out. `shutOut` holds the place that ended and the seat that the row holds now, or `going` for a seat that an organiser ended
 * after the start by keeping the person out. It is null for a place or a seat that ended before the start. Otherwise somebody could write abuse, show it to the person it is
 * about, and keep them out before they report it.
 */
export function canReportNote(note: NoteFacts, event: EventFacts, viewer: SeeFacts["viewer"], place: Standing["place"], seat: SeatNow,
  shutOut: { place: Standing["place"]; seat: SeatNow; days: number } | null): boolean {
  if (viewer !== "member" || event.hidden) return false;
  return canReadNote(note, event, place, seat) || (shutOut !== null && shutOut.days < CLUB_REPORT_DAYS && canReadNote(note, event, shutOut.place, shutOut.seat));
}

/** How many of those who wait get a seat now. `seats` null: no limit. Nobody gets one once it has started. */
export function seatsToGive(event: EventFacts, { seats, going, waiting }: { seats: number | null; going: number; waiting: number }): number {
  if (event.cancelled || event.started) return 0;
  return seats === null ? waiting : Math.min(waiting, Math.max(0, seats - going));
}

/** What a person can do at a tasting that they can see, in the order a page shows it. `isFree`: there is a seat to give (`seatsToGive`), whoever of those who wait would get it. */
export function eventActions(club: ClubFacts, event: EventFacts, place: Standing["place"], seat: SeatNow, isFree = false): EventAction[] {
  const runs = place === "organiser" && !club.closed && !event.cancelled;
  const can: Record<EventAction, boolean> = {
    come: isIn(place) && !club.closed && !event.cancelled && !event.started && (seat === "none" || (seat === "waiting" && isFree)),
    stay_away: seat === "going" || seat === "waiting",
    note: !event.cancelled && takesPart(event, place, seat),
    edit: runs && !event.started,
    cancel: runs && !event.ended,
    wines: runs,
  };
  return (Object.keys(can) as EventAction[]).filter((action) => can[action]);
}

const minute = (instant: number) => new Date(instant).toISOString().replace("Z", "000Z");
/** The moments that a wall clock and a zone mean. `unclear`: a clock change skips that time or brings it twice. `unknown`: there is no such day or zone. */
export function eventTimeOf({ startsLocal, timeZone, minutes }: { startsLocal: string; timeZone: string; minutes: number }): EventTime | "unclear" | "unknown" {
  const [year, month, day, hour, minuteOfHour] = startsLocal.split(/[-T:]/).map(Number);
  const start = venueClock(timeZone)?.toUtc({ year, month, day, hour, minute: minuteOfHour, second: 0 });
  if (!start || start.kind === "invalid") return "unknown";
  if (start.kind !== "exact") return "unclear";
  const instant = Date.parse(start.instant), end = instant + minutes * 60_000;
  // Swedish writes a time as 2027-03-14 19:00.
  const endsLocal = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "short" }).format(end).replace(" ", "T");
  return { startsAt: minute(instant), startsLocal, timeZone, endsAt: minute(end), endsLocal };
}
