import { z } from "zod";

import { memberIdSchema, PEOPLE_REFUSALS, personSchema } from "@/domains/pilot/people/port";
import { halfStarsSchema } from "@/domains/pilot/reviews/port";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { TIME_ZONE_NAME } from "@/domains/pilot/venue-settings/time-zone-name";
import { editionIdSchema, namedWineSchema, pickedWineSchema, wineIdSchema } from "@/domains/pilot/wines/port";
import { SETUP_REFUSALS } from "@/domains/setup/onboarding-contract";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import { at, clubPlaceSchema, CLUBS_NOT_FOUND, count, id, line, pageAfter, pageOf, paragraphs, rowVersion } from "./shapes";

/**
 * Tastings: the second part of the Clubs port, and the request to lane S for the migration `club_events`. Other lanes import it
 * from `./port`. `./event-rules` holds the decisions as plain functions. What is said in `./port` about replays, blocks, removals,
 * endings, suspended organisers and accounts that are turned off holds here too. What the database must hold and do beyond the types:
 *
 * Seeing. `can_see` for `club_event` is `canSeeEvent`: whoever can see the club, and with the audience `club` only those who are
 *   in it. A tasting that a moderator hid is closed to its organisers too. `club_event` is a shared kind.
 * Seats. Only somebody who is in the club takes one. One row for a person and a tasting: going, waiting or kept out, and since
 *   when. A yes waits behind those who wait already. Then, in the same transaction, free seats go to those who have waited longest
 *   (`seatsToGive`), so a yes gets one at once while one is free and nobody waits. The same happens before the start with
 *   every `save_event`, `coming: false` and `keep_out` that answers `done`, and whenever the end of a place in the club takes a row with it.
 *   Somebody whose account is turned off is passed over and keeps their turn, and a seat they hold stays taken. Both numbers on a card, `going`
 *   and `waiting`, still count them. Nothing happens when the account is on again. But a yes from somebody who waits already hands out the free
 *   seats first, in the same order, so perhaps to somebody who has waited longer. It answers `unchanged` only when the caller still waits after
 *   that. Whatever ends a place in the club ends that person's seats in tastings that haven't started. In one that
 *   has started the row stays, for the notes and their reports, and opens nothing by itself: every read, every notice and the numbers on a card
 *   ask `club_place` as well, so somebody who was put out reads no address and no guest list on the next request.
 * Kept out. An organiser keeps one person out of one tasting. That person is told `none`, and a yes answers EVENTS_UNAVAILABLE. The row
 *   stays when they leave the club. As a removal does, it holds for the actor, also when the profile closes and they join Terroir again:
 *   nobody reads that the new id is the same person, and the row leaves the list. While somebody is an organiser theirs doesn't count, and
 *   their yes ends it. One that is made after the start remembers that the person was going, so that a slip can be put right. When a profile
 *   closes, its other rows go. A command that names the id of a closed profile changes nothing and answers the same whoever came back since:
 *   EVENTS_UNAVAILABLE to keep out, and `unchanged` to let in.
 * Address. Only the view `event` ever answers it, by `canReadAddress`. No other result, refusal, notice, list, report or log holds
 *   it.
 * Wines. Each wine on the list has a `shownAt`: since when the people who see the tasting can read it. In a `blind` tasting a wine that is added
 *   is covered: `shownAt` is null until an organiser shows it. While it is covered only organisers get the wine. Everyone else gets its
 *   number on the list and the id of the pour, never the wine's own ids: anyone can open a page by its id. Every read that starts from a wine,
 *   in any lane, leaves a covered one out, for organisers too, and so does every count. A pour never changes its wine: another wine is another
 *   pour, so a note or a show from an old page never lands on a wine that the person didn't see. When a tasting that has started is cancelled, or its
 *   club closes, its covered wines are shown, because nobody could do it any more.
 * Notes. A note is about one pour, one for each profile and pour. It outlasts a closed profile and an account that is turned off, as "Former
 *   member", and whoever wrote it can still read and delete it from a later profile. Its own rule for `can_see` is `canReadNote`: its
 *   writer, and once that wine is shown whoever takes part. So nobody's note tells what is in a covered glass. A block either way, withdrawn
 *   consent and a moderator's hide take it out of every list but the writer's own. Notes can also be written, changed and deleted when the
 *   club is closed. After a cancel nobody writes one, and those who took part can still read them. A tasting note is not a review and counts in no average.
 * Muted. The view `notes` leaves out what somebody wrote whom the reader muted (`has_muted`), until the profile that wrote it shows as a "Former
 *   member". From then on no mute leaves it out, and that is meant: one that is made or undone later would tell whose note it was. A mute
 *   changes nothing else about a note: neither `can_see` nor `could_open` asks for it. It takes nobody out of the guests or the people of the
 *   club either. The migration `club_events` (0236) doesn't ask for mutes yet. That comes with the migration `club_rooms`.
 * Time. The database keeps the wall clock and the zone as they were typed, and the moments they mean (`eventTimeOf`). It refuses a time
 *   that a clock change skips or brings twice, and a zone that isn't on its own list (0179).
 * Closing a club cancels its tastings that haven't ended. A cancelled one stays readable and can't come back.
 * Reports. `could_open` is `canReportEvent` for a tasting and `canReportNote` for a note. Any place that somebody else ended in the 30 days of
 *   `./port` counts, not only the last one, until the person is in again by their own way or closes their profile. For a note it counts only when it
 *   ended after the start, with the seat that the row holds, and so does a seat that an organiser ended by keeping the person out after the start. An
 *   organiser without a seat who loses the role can't report a note any more, but still the tasting and the club. The copy of a tasting holds the
 *   title, `about` and the area, never the address or a wine. The copy of a note holds its words, or an empty text, never null, for one with stars
 *   alone. `is_party` for both is as for the club: everybody who is in it or was in it in those 30 days, beside the writers that Safety counts.
 * Order. As in `./port`: the open profile, a replay, the locks, `assert_can_act` once for what `EVENTS_ADDING` names, EVENTS_NOT_FOUND, then
 *   EVENTS_NOT_MEMBER, EVENTS_NOT_ORGANISER or EVENTS_NOT_GUEST, then EVENTS_STALE, then `unchanged`, and then the rest. `cancel_event`, `keep_out` with
 *   `out: true`, `coming: false` and `delete_note` only take something back, so they work in a tasting that a moderator hid too.
 * Suspended. As in `./port`: a suspended organiser can't keep out somebody who is going or waits, or cancel a tasting of a club that has another
 *   organiser.
 * Locks. As in `./port`, with the lock on the pair for `keep_out`: the club, then the tasting, then a note, each as a report and a decision lock it
 *   (`lock_item`). The club is found first, without a lock, as `./port` says: nothing is locked for somebody who can't see the tasting, or who has
 *   no seat or note of their own to take back. Whatever ends a place or closes a club then takes every tasting that it changes, in order of id. A
 *   closing profile takes, after all its clubs, every tasting in which it still has a row, also in a club that it has left, all in one order of id.
 *   So the last seat goes to one person.
 * Notices, last and in one pass with those of `./port`, by nobody and about the tasting, to people whose place in the club counts at that moment and
 *   whose account isn't turned off: `event_moved` to everyone going or waiting when the time, the zone, the area or the address changes,
 *   `event_cancelled` to the same people, `event_seat` to somebody who waited and has a seat now, but not for their own yes.
 * Functions, as in `./port`. To `authenticated`: write_club_event(p_operation_key uuid, p_command jsonb) and read_club_events(p_query jsonb). To
 *   `service_role` alone: public_club_events(p_query jsonb) for `event`, `club_events` and `wine_events`. The migration also adds the switches
 *   `club_event` and `event_note`, off, the allowances below, and both kinds to `item_facts`, `can_see`, `could_open` and `is_party`.
 */
export { canKeepOut, canReadAddress, canReadGuests, canReadNote, canReportEvent, canReportNote, canSeeEvent, eventActions, eventTimeOf, seatsToGive, takesPart } from "./event-rules";
export type { EventFacts, SeatNow } from "./event-rules";

/** `everyone`: whoever can see the club, signed out too when the club isn't private. `club`: those who are in it. */
export const eventAudienceSchema = z.enum(["everyone", "club"]);
export type EventAudience = z.infer<typeof eventAudienceSchema>;
/** There is no "started" and no "ended": compare the times with now. */
export const eventStateSchema = z.enum(["planned", "cancelled"]);
export type EventState = z.infer<typeof eventStateSchema>;
/** Where one person stands. `none` also for somebody who is kept out. */
export const seatSchema = z.enum(["none", "going", "waiting"]);
export type Seat = z.infer<typeof seatSchema>;
export const eventActionSchema = z.enum(["come", "stay_away", "note", "edit", "cancel", "wines"]);
export type EventAction = z.infer<typeof eventActionSchema>;

export const EVENT_SEATS_MAX = 500;
export const EVENT_WINES_MAX = 40;
export const EVENT_MINUTES_MAX = 1440;
export const EVENT_ADDRESS_MAX = 300;
export const NOTE_MAX = 1000;
/** The rows this migration adds to `write_allowances`. `plan_event`: plan or change a tasting or its wines. */
export const EVENTS_HOURLY_ALLOWANCES = { plan_event: 60, answer_event: 60, event_note: 200 } as const;

const wallClock = (year: string) => z.string().regex(new RegExp(`^${year}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])T([01]\\d|2[0-3]):[0-5]\\d$`));
/** The clock on the wall at the tasting, to the minute: `2027-03-14T19:00`. */
export const wallClockSchema = wallClock("20\\d\\d");
/** A place such as "Europe/Paris". Offer `venueTimeZones()`, which holds only names that the database takes. */
export const timeZoneSchema = z.string().max(60).regex(TIME_ZONE_NAME);
/**
 * For every lane that shows when a tasting is. Show `startsLocal` and `endsLocal` with the zone, so that nobody has to convert them.
 * A night that begins in 2099 ends in 2100.
 */
export const eventTimeSchema = z.strictObject({ startsAt: at, startsLocal: wallClockSchema, timeZone: timeZoneSchema, endsAt: at, endsLocal: wallClock("(20\\d\\d|2100)") });
export type EventTime = z.infer<typeof eventTimeSchema>;

/* ---------------------------------------------------------------- Commands: the body of POST /api/pilot/clubs/events */

/**
 * `area` is for everyone who sees the tasting, `address` only for people with a seat. `seats` null: no limit. `blind` says
 * whether a wine that is added is covered: changing it covers or shows nothing that is on the list already.
 */
const details = {
  title: line(100), about: paragraphs(2000).nullable(), audience: eventAudienceSchema, blind: z.boolean(),
  startsLocal: wallClockSchema, timeZone: timeZoneSchema, minutes: z.number().int().min(15).max(EVENT_MINUTES_MAX),
  area: line(80).nullable(), address: paragraphs(EVENT_ADDRESS_MAX).nullable(), seats: z.number().int().min(1).max(EVENT_SEATS_MAX).nullable(),
};
const event = { eventId: id };
/**
 * The version that the organiser opened, otherwise EVENTS_STALE. Saving the tasting or its list, showing a wine and cancelling make a new one, and so
 * does closing the club when that cancels it. Answers, seats, people who are kept out and notes don't.
 */
const versioned = { ...event, expectedVersion: rowVersion };
const once = <T>(values: T[]) => new Set(values).size === values.length;

export const eventsCommandSchema = z.discriminatedUnion("kind", [
  /** A start that isn't still to come is EVENTS_TIME_PAST. One that `eventTimeOf` calls `unclear` is EVENTS_TIME_UNCLEAR, and `unknown` is EVENTS_REQUEST_INVALID. */
  z.strictObject({ kind: z.literal("plan_event"), clubId: id, ...details }),
  /** Until it starts. Fewer seats than people who are going is EVENTS_SEATS_TAKEN: nobody loses a seat to a smaller number. */
  z.strictObject({ kind: z.literal("save_event"), ...versioned, ...details }),
  /** Until it ends. It can't be undone. */
  z.strictObject({ kind: z.literal("cancel_event"), ...event }),
  /**
   * `coming: true` takes a seat or waits for one, until the start. `coming: false` gives it up, at any time, and without a row
   * changes nothing and answers the same for any id, real or not. So it does for somebody who isn't in the club any more.
   */
  z.strictObject({ kind: z.literal("answer_event"), ...event, coming: z.boolean() }),
  /**
   * An organiser keeps one person out of this tasting, or lets them answer again. They stay in the club. It works at any time, also after a cancel or
   * the end, until the club is closed. Only a member can be kept out: anybody else is EVENTS_UNAVAILABLE. `out: false` gives back the seat
   * that `out: true` took after the start. For somebody who was kept out under an earlier profile it ends that too, and still answers `unchanged`.
   */
  z.strictObject({ kind: z.literal("keep_out"), ...event, memberId: memberIdSchema, out: z.boolean() }),
  /**
   * The whole list in its new order: a `pourId` is a pour that stays as it is, a `wine` is one that is added. So nobody has to send back a wine whose
   * page is hidden or was merged. A pour that the tasting doesn't have is EVENTS_REQUEST_INVALID. Leaving out one that somebody wrote a note about is
   * EVENTS_WINE_HAS_NOTES. Only an added wine is asked for: a page that can't be found, or a vintage of another page, is EVENTS_WINE_NOT_FOUND.
   */
  z.strictObject({
    kind: z.literal("save_wines"), ...versioned,
    wines: z.array(z.union([z.strictObject({ pourId: id }), z.strictObject({ wine: pickedWineSchema })])).max(EVENT_WINES_MAX)
      .refine((wines) => once(wines.flatMap((one) => ("pourId" in one ? one.pourId : [])))),
  }),
  /** Shows these covered wines, for good. One that another organiser took off meanwhile is EVENTS_STALE. */
  z.strictObject({ kind: z.literal("show_wines"), ...event, pourIds: z.array(id).min(1).max(EVENT_WINES_MAX).refine(once) }),
  /** For somebody who takes part (`takesPart`), about a covered wine too. It changes the person's own note about that wine, which keeps its id, its time and a moderator's hide. */
  z.strictObject({ kind: z.literal("save_note"), ...event, pourId: id, words: paragraphs(NOTE_MAX).nullable(), halfStars: halfStarsSchema.nullable() })
    .refine(({ words, halfStars }) => words !== null || halfStars !== null),
  /** One's own. Without one it changes nothing and answers the same for any id, real or not. */
  z.strictObject({ kind: z.literal("delete_note"), noteId: id }),
]);
export type EventsCommand = z.infer<typeof eventsCommandSchema>;
export type EventsCommandKind = EventsCommand["kind"];
/** The commands that add or show something, with the switch and the allowance each asks for. `coming: false` and `out` are no such command. */
export const EVENTS_ADDING = {
  plan_event: ["club_event", "plan_event"], save_event: ["club_event", "plan_event"], save_wines: ["club_event", "plan_event"],
  show_wines: ["club_event", "plan_event"], answer_event: ["club_event", "answer_event"], save_note: ["event_note", "event_note"],
} as const satisfies Partial<Record<EventsCommandKind, readonly ["club_event" | "event_note", keyof typeof EVENTS_HOURLY_ALLOWANCES]>>;

export const eventsRequestSchema = z.strictObject({ version: z.literal(1), accountId: id, operationKey: id, command: eventsCommandSchema });
export type EventsRequest = z.infer<typeof eventsRequestSchema>;

const answered = { version: z.literal(1), operationKey: id, replayed: z.boolean(), outcome: z.enum(["done", "unchanged"]) };
export const eventsResultSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...answered, kind: z.enum(["plan_event", "save_event", "cancel_event", "save_wines", "show_wines"]), ...event, eventVersion: rowVersion }),
  /** `seat`: where the caller stands now. */
  z.strictObject({ ...answered, kind: z.literal("answer_event"), ...event, seat: seatSchema }),
  z.strictObject({ ...answered, kind: z.literal("keep_out"), ...event, memberId: memberIdSchema, out: z.boolean() }),
  z.strictObject({ ...answered, kind: z.literal("save_note"), ...event, pourId: id, noteId: id }),
  z.strictObject({ ...answered, kind: z.literal("delete_note"), noteId: id }),
]);
export type EventsResult = z.infer<typeof eventsResultSchema>;

/** Whether an answer proves that this request was carried out. Any other answer leaves the outcome unknown. */
export function matchesEventsResult({ operationKey, command }: EventsRequest, result: EventsResult): boolean {
  if (result.operationKey !== operationKey || result.kind !== command.kind) return false;
  if (command.kind === "answer_event" && result.kind === "answer_event" && command.coming !== (result.seat !== "none")) return false;
  return (["eventId", "memberId", "pourId", "noteId", "out"] as const).every((key) => !(key in command)
    || (result as Record<string, unknown>)[key] === (command as Record<string, unknown>)[key]);
}

/* ---------------------------------------------------------------- Reads: the query of GET /api/pilot/clubs/events */

const when = z.enum(["coming", "past"]);
export const GUEST_LISTS = ["going", "waiting", "kept_out"] as const;
export const eventsQuerySchema = z.discriminatedUnion("view", [
  z.strictObject({ view: z.literal("event"), ...event }),
  /** One club's tastings that the reader can see. `coming`: those that haven't ended, soonest first. `past`: the others, latest first. */
  z.strictObject({ view: z.literal("club_events"), clubId: id, when, after: pageAfter }),
  /** The tastings where the reader is going, waits or wrote a note, in the same order. Only those that they can see: one that a moderator hid is left out. */
  z.strictObject({ view: z.literal("my_events"), when, after: pageAfter }),
  /** The tastings that the reader can see, that aren't cancelled, and where this wine is shown, latest shown first. With `edition` one
   * vintage, without it all of them. Any id that stands for the page will do. None for a page that a moderator hid. */
  z.strictObject({ view: z.literal("wine_events"), wine: wineIdSchema, edition: editionIdSchema.optional(), after: pageAfter }),
  /** Longest on the list first. By `canReadGuests`, otherwise EVENTS_NOT_GUEST for `going` and EVENTS_NOT_ORGANISER for the others. */
  z.strictObject({ view: z.literal("guests"), ...event, list: z.enum(GUEST_LISTS), after: pageAfter }),
  /** What others and the reader wrote about one wine, oldest first. Before that wine is shown only the reader's own. */
  z.strictObject({ view: z.literal("notes"), ...event, pourId: id, after: pageAfter }),
  /** Everything the reader wrote, latest first, also at a tasting that they can't open any more. */
  z.strictObject({ view: z.literal("my_notes"), after: pageAfter }),
]);
export type EventsQuery = z.infer<typeof eventsQuerySchema>;

/** What was stored. A read checks its shape and never refuses its words. */
const stored = z.string().min(1);
export const eventCardSchema = z.strictObject({
  eventId: id, clubId: id, clubName: stored, title: stored, state: eventStateSchema, time: eventTimeSchema, audience: eventAudienceSchema,
  area: stored.nullable(), seats: count.nullable(), going: count, waiting: count,
});
export type EventCard = z.infer<typeof eventCardSchema>;
/** In the order of the list. `wine` is null while the wine is covered, except for organisers, and when a moderator hid its page. `shownAt` says which. */
export const pourSchema = z.strictObject({ pourId: id, shownAt: at.nullable(), wine: namedWineSchema.nullable() });
export type Pour = z.infer<typeof pourSchema>;
const written = { noteId: id, words: stored.nullable(), halfStars: halfStarsSchema.nullable(), writtenAt: at };

/**
 * Every read, by the `view` the route takes. `event`, `club_events` and `wine_events` are open to a visitor, and to an account that
 * has not joined or is turned off: `public_club_events` answers those, with no person, no address, no private or closed club and no
 * tasting with the audience `club`. `read_club_events` raises SETUP_ACTOR_DISABLED, PEOPLE_NOT_JOINED and then PEOPLE_AGE_NEEDED,
 * and never answers as for a visitor. Only `my_notes` doesn't ask for the age answer.
 */
export const EVENTS_VIEWS = {
  event: z.strictObject({
    ...eventCardSchema.shape, about: stored.nullable(), blind: z.boolean(), eventVersion: rowVersion,
    /** By `canReadAddress`, null for everyone else and when there is none. */
    address: stored.nullable(), wines: z.array(pourSchema).max(EVENT_WINES_MAX),
    /** Null for a visitor, and for an account that has not joined or is turned off. `place`: in the club. `can` is `eventActions`: what this person can do here now, apart from a refusal of `assert_can_act` or for being suspended. */
    me: z.strictObject({ memberId: memberIdSchema, place: clubPlaceSchema, seat: seatSchema, since: at.nullable(), can: z.array(eventActionSchema) })
      .refine(({ seat, since }) => (seat === "none") === (since === null)).nullable(),
  }),
  club_events: pageOf(eventCardSchema),
  my_events: pageOf(z.strictObject({ event: eventCardSchema, seat: seatSchema })),
  wine_events: pageOf(z.strictObject({ event: eventCardSchema, pourId: id, shownAt: at, wine: namedWineSchema })),
  /** Leaves out anyone who is blocked either way, who isn't in the club any more, or whose account is turned off. `canChange` is `canKeepOut`: on the list `kept_out` it means that they can be let in. */
  guests: pageOf(z.strictObject({ person: personSchema, since: at, canChange: z.boolean() })),
  notes: pageOf(z.strictObject({ ...written, person: personSchema, mine: z.boolean() })),
  /**
   * `title` is null while a moderator hides the tasting or its club. `wine` is null while it is covered, and when a moderator hid its page. Once it is
   * shown the writer reads it, also at a tasting that they can't open any more.
   */
  my_notes: pageOf(z.strictObject({ ...written, ...event, title: stored.nullable(), time: eventTimeSchema, pourId: id, wine: namedWineSchema.nullable() })),
} as const;
export type EventsView = keyof typeof EVENTS_VIEWS;
export type EventsRead<V extends EventsView> = z.infer<(typeof EVENTS_VIEWS)[V]>;
/** A read as the route answers it. `accountId` is who is signed in, joined or not, and null for a visitor. */
export const eventsViewAnswerSchema = <V extends EventsView>(view: V) =>
  z.strictObject({ version: z.literal(1), accountId: id.nullable(), view: z.literal(view), body: EVENTS_VIEWS[view] });

/* ---------------------------------------------------------------- Refusals */

/** Every refusal, with the status and the plain message a route answers. The database raises the code. */
export const EVENTS_REFUSALS = {
  SETUP_AUTH_REQUIRED: SETUP_REFUSALS.SETUP_AUTH_REQUIRED,
  SETUP_ACTOR_DISABLED: SAFETY_REFUSALS.SETUP_ACTOR_DISABLED,
  [ACCOUNT_CHANGED]: SAFETY_REFUSALS[ACCOUNT_CHANGED],
  /** From `assert_can_act`, in its order. */
  PEOPLE_NOT_JOINED: PEOPLE_REFUSALS.PEOPLE_NOT_JOINED,
  PEOPLE_AGE_NEEDED: PEOPLE_REFUSALS.PEOPLE_AGE_NEEDED,
  PEOPLE_CONSENT_NEEDED: PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED,
  SAFETY_SUSPENDED: SAFETY_REFUSALS.SAFETY_SUSPENDED,
  SAFETY_NOT_OPEN: SAFETY_REFUSALS.SAFETY_NOT_OPEN,
  SAFETY_SLOW_DOWN: SAFETY_REFUSALS.SAFETY_SLOW_DOWN,
  EVENTS_REQUEST_INVALID: { status: 400, message: "Something in this request isn't right. Nothing was saved." },
  EVENTS_KEY_CONFLICT: { status: 409, message: "This request was already used for something else. Nothing new was saved." },
  /** For `plan_event` and `club_events`, which name a club. */
  CLUBS_NOT_FOUND,
  /** One answer for missing, hidden, and not for this reader. */
  EVENTS_NOT_FOUND: { status: 404, message: "We can't find that tasting. It may be private or taken down." },
  EVENTS_WINE_NOT_FOUND: { status: 404, message: "We can't find one of these wines. Nothing was saved." },
  /** Whoever can see the tasting but isn't in the club. */
  EVENTS_NOT_MEMBER: { status: 403, message: "Join the club first to come to this tasting." },
  EVENTS_NOT_ORGANISER: { status: 403, message: "Only an organiser of this club can do that." },
  EVENTS_NOT_GUEST: { status: 403, message: "This is for people who are coming to the tasting." },
  EVENTS_STALE: { status: 409, message: "This tasting changed after you opened it. Nothing you entered was saved." },
  EVENTS_TIME_PAST: { status: 409, message: "That time has passed. Choose a later one." },
  EVENTS_TIME_UNCLEAR: { status: 409, message: "The clocks change at that time. Choose another one." },
  EVENTS_SEATS_TAKEN: { status: 409, message: "More people are coming than that. Nothing was saved." },
  EVENTS_WINE_HAS_NOTES: { status: 409, message: "Somebody wrote a note about a wine that you changed or took off. Nothing was saved." },
  /** One answer for a tasting that is cancelled, started or over, a closed club, and somebody who is kept out. It never says which. */
  EVENTS_UNAVAILABLE: { status: 409, message: "You can't do that for this tasting. Nothing was saved." },
} as const satisfies Record<string, { status: number; message: string }>;
export type EventsRefusalCode = keyof typeof EVENTS_REFUSALS;
export function isEventsRefusal(code: string): code is EventsRefusalCode {
  return Object.hasOwn(EVENTS_REFUSALS, code);
}

/* ---------------------------------------------------------------- What the fake and the real adapter both provide */

export type EventsAnswer<T> = { ok: true; value: T } | { ok: false; refusal: EventsRefusalCode };

/** One reader's way in, signed in or a visitor whose age the server checked. The session says who it is: no method takes an actor. */
export interface EventsPort {
  run(request: EventsRequest): Promise<EventsAnswer<EventsResult>>;
  read<Q extends EventsQuery>(query: Q): Promise<EventsAnswer<EventsRead<Q["view"]>>>;
}
