"use client";

import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import type { EventCard, EventsRead } from "@/domains/pilot/clubs/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { Moved } from "../safety/settled-press";
import { CARD } from "../setup/setup-api";
import { ClubList, type Paged } from "./club-list";
import type { ClubListCategory, ClubListFilterConfig } from "./club-list-filters";
import { ClubsProblem } from "./clubs-reader";
import { aboutEvent, eventHref, isOver, isStarted, planHref, seatsWords, seatWords } from "./events-words";
import { useClubsRead } from "./use-clubs-read";
import { useMinute } from "./use-minute";

const keyOfEvent = (event: EventCard) => event.eventId;
const eventText = (event: EventCard) => `${event.title} ${aboutEvent(event)}`;

const CLUB_EVENT_CATEGORIES: readonly ClubListCategory<EventCard>[] = [
  { id: "planned", label: "Planned", match: (event) => event.state === "planned" },
  { id: "cancelled", label: "Cancelled", match: (event) => event.state === "cancelled" },
];

const CLUB_EVENT_FILTER: ClubListFilterConfig<EventCard> = {
  searchLabel: "Search loaded tastings",
  placeholder: "Title, area or date",
  clearSearchLabel: "Clear tastings search",
  textOf: eventText,
  categoryLabel: "Filter tastings",
  allCategoryLabel: "All tastings",
  categories: CLUB_EVENT_CATEGORIES,
  singular: "tasting",
  plural: "tastings",
};

const PAST_CLUB_EVENT_FILTER: ClubListFilterConfig<EventCard> = {
  ...CLUB_EVENT_FILTER,
  searchLabel: "Search past tastings",
  clearSearchLabel: "Clear past tastings search",
  categoryLabel: "Filter past tastings",
};

/** One tasting as a link to its page. */
export function EventLink({ event, note }: { event: EventCard; note?: string }) {
  const href = eventHref(event.eventId), now = useMinute();
  return (
    <Link href={href} onClick={guarded(href)} className="grid min-h-14 content-center rounded-md py-xs focus-ring">
      <span className="block text-body-lg font-semibold wrap-anywhere"><bdi>{event.title}</bdi></span>
      <span className="block text-ink-soft wrap-anywhere">{aboutEvent(event)}</span>
      {event.state === "cancelled" ? null : <span className="block text-ink-soft">{seatsWords(event, isOver(event, now))}</span>}
      {note ? <span className="block font-medium">{note}</span> : null}
    </Link>
  );
}

type Who = { clubId: string; accountId: string | null; /** Another value reads them again. */ check: unknown };

/** The tastings of one club that this person can see: what is still to come, and after a press what is over. */
export function ClubTastings({ mayPlan, ...who }: Who & { /** This person runs the club, and it is open. */ mayPlan: boolean }) {
  const [isOpen, setIsOpen] = useState(false), coming = useClubsRead({ view: "club_events", clubId: who.clubId, when: "coming" }, who.accountId, who.check);
  const { value, problem, read } = coming, moved = useContext(Moved);
  // A refusal is about the person or the club, and the page above says it. Tastings may also come later than clubs do.
  const unread = problem?.code === "unknown" ? problem : null, isShown = value !== null || unread !== null;
  const drawn = JSON.stringify([value, unread?.words]), plan = planHref(who.clubId);
  useLayoutEffect(() => { moved(); }, [moved, drawn]);
  if (!isShown) return null;
  return (
    <section className={CARD}>
      <h2 tabIndex={-1} className="font-serif text-subheading focus-ring">Tastings</h2>
      {value?.rows.length === 0 ? <p className="mt-sm text-control text-ink-soft">No tastings are planned.</p> : null}
      {unread && !unread.ofMore ? <div className="mt-sm"><ClubsProblem problem={unread} of="tastings" onRetry={() => void read()} /></div> : null}
      <ClubList list={coming} keyOf={keyOfEvent} more="Show more tastings" filter={CLUB_EVENT_FILTER}>{(event) => <EventLink event={event} />}</ClubList>
      {mayPlan ? <div className="mt-md"><Link href={plan} onClick={guarded(plan)} className={SECONDARY_LINK}>Plan a tasting</Link></div> : null}
      {isOpen ? <PastTastings {...who} /> : value ? <div className="mt-md"><PressButton onClick={() => setIsOpen(true)}>Show past tastings</PressButton></div> : null}
    </section>
  );
}

function PastTastings({ clubId, accountId, check }: Who) {
  const past = useClubsRead({ view: "club_events", clubId, when: "past" }, accountId, check);
  return <Opened {...PAST} list={past} keyOf={keyOfEvent} filter={PAST_CLUB_EVENT_FILTER}>{(event) => <EventLink event={event} />}</Opened>;
}
const PAST = { title: "Past tastings", of: "past tastings", none: "There are no past tastings yet.", more: "Show more past tastings" };

/** A list that a press opened. The button that was pressed goes, so the reader goes on at its title. */
export function Opened<Row>({ title, of, none, more, list, keyOf, filter, children }: {
  title: string; /** Names it after "Try again". */ of: string; /** What it says without a row. */ none: string; more: string; list: Paged<Row>; keyOf: (row: Row) => string; filter?: ClubListFilterConfig<Row>; children: (row: Row) => ReactNode;
}) {
  const { value, problem, busy, read } = list, moved = useContext(Moved), top = useRef<HTMLHeadingElement>(null);
  const said = value === null ? (busy ? "Loading…" : "") : value.rows.length === 0 ? none : "", drawn = JSON.stringify([value, said, problem?.words]);
  useLayoutEffect(() => { moved(); }, [moved, drawn]);
  useEffect(() => { top.current?.focus({ preventScroll: true }); }, []);
  return (
    <div className="mt-lg">
      <h3 ref={top} tabIndex={-1} className="text-body-lg font-semibold focus-ring">{title}</h3>
      <p role="status" className="mt-sm text-control text-ink-soft empty:hidden">{said}</p>
      {problem && !problem.ofMore ? <div className="mt-sm"><ClubsProblem problem={problem} of={of} onRetry={() => void read()} /></div> : null}
      <ClubList list={list} keyOf={keyOf} more={more} filter={filter}>{children}</ClubList>
    </div>
  );
}

type Mine = EventsRead<"my_events">["rows"][number];
const keyOfMine = ({ event }: Mine) => event.eventId;

const PAST_MY_TASTING_CATEGORIES: readonly ClubListCategory<Mine>[] = [
  { id: "going", label: "You had a seat", match: ({ event, seat }) => event.state === "planned" && seat === "going" },
  { id: "waiting", label: "Didn’t get a seat", match: ({ event, seat }) => event.state === "planned" && seat === "waiting" },
  { id: "cancelled", label: "Cancelled", match: ({ event }) => event.state === "cancelled" },
];

function MyTasting({ row: { event, seat } }: { row: Mine }) {
  const now = useMinute();
  return <EventLink event={event} note={seat === "none" || event.state === "cancelled" ? undefined : seatWords(seat, event, now)} />;
}

/** The tastings where this person has a seat or waits for one. Nothing for somebody who has none. */
export function NextTastings({ list }: { list: Paged<Mine> }) {
  const { value, problem, read } = list, moved = useContext(Moved), now = useMinute(), unread = problem?.code === "unknown" ? problem : null, drawn = JSON.stringify([value, unread?.words]);
  useLayoutEffect(() => { moved(); }, [moved, drawn]);
  const filter = useMemo<ClubListFilterConfig<Mine>>(() => ({
    categoryLabel: "Filter next tastings",
    allCategoryLabel: "All tastings",
    categories: [
      { id: "going", label: "You have a seat", match: ({ event, seat }) => event.state === "planned" && seat === "going" },
      { id: "waiting", label: "Waiting for a seat", match: ({ event, seat }) => event.state === "planned" && seat === "waiting" && !isStarted(event, now) },
      { id: "missed", label: "Didn’t get a seat", match: ({ event, seat }) => event.state === "planned" && seat === "waiting" && isStarted(event, now) },
      { id: "cancelled", label: "Cancelled", match: ({ event }) => event.state === "cancelled" },
    ],
    singular: "tasting",
    plural: "tastings",
    minRows: 3,
  }), [now]);
  if (!unread && !value?.rows.length) return null;
  return (
    <section className={CARD}>
      <h2 tabIndex={-1} className="font-serif text-subheading focus-ring">Your next tastings</h2>
      {unread && !unread.ofMore ? <div className="mt-sm"><ClubsProblem problem={unread} of="your tastings" onRetry={() => void read()} /></div> : null}
      <ClubList list={list} keyOf={keyOfMine} more="Show more of your tastings" filter={filter}>{(row) => <MyTasting row={row} />}</ClubList>
    </section>
  );
}

/** What is over, behind a press: few people look for it each time. */
export function MyPast(who: Omit<Who, "clubId">) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <section className={CARD}>
      <h2 tabIndex={-1} className="font-serif text-subheading focus-ring">Your past tastings</h2>
      {isOpen ? <MyPastTastings {...who} /> : <div className="mt-md"><PressButton onClick={() => setIsOpen(true)}>Show past tastings</PressButton></div>}
    </section>
  );
}

function MyPastTastings({ accountId, check }: Omit<Who, "clubId">) {
  const past = useClubsRead({ view: "my_events", when: "past" }, accountId, check);
  const filter = useMemo<ClubListFilterConfig<Mine>>(() => ({
    searchLabel: "Search past tastings",
    placeholder: "Title, area or date",
    clearSearchLabel: "Clear past tastings search",
    textOf: ({ event, seat }) => `${eventText(event)}${event.state === "cancelled" ? "" : seat === "going" ? " You had a seat" : seat === "waiting" ? " Didn’t get a seat" : ""}`,
    categoryLabel: "Filter past tastings",
    allCategoryLabel: "All tastings",
    categories: PAST_MY_TASTING_CATEGORIES,
    singular: "tasting",
    plural: "tastings",
  }), []);
  return <Opened {...PAST} list={past} keyOf={keyOfMine} filter={filter}>{(row) => <MyTasting row={row} />}</Opened>;
}
