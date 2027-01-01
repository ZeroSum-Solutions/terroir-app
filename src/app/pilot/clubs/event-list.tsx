"use client";

import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { EventCard } from "@/domains/pilot/clubs/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { Moved } from "../safety/settled-press";
import { CARD } from "../setup/setup-api";
import { ClubList } from "./club-list";
import { ClubsProblem } from "./clubs-reader";
import { aboutEvent, eventHref, seatsWords } from "./events-words";
import { useClubsRead } from "./use-clubs-read";

/** One tasting as a link to its page. */
export function EventLink({ event, note }: { event: EventCard; note?: string }) {
  const href = eventHref(event.eventId);
  return (
    <Link href={href} onClick={guarded(href)} className="grid min-h-14 content-center rounded-md py-xs focus-ring">
      <span className="block text-body-lg font-semibold wrap-anywhere"><bdi>{event.title}</bdi></span>
      <span className="block text-ink-soft wrap-anywhere">{aboutEvent(event)}</span>
      {event.state === "cancelled" ? null : <span className="block text-ink-soft">{seatsWords(event)}</span>}
      {note ? <span className="block font-medium">{note}</span> : null}
    </Link>
  );
}

type Who = { clubId: string; accountId: string | null; /** Another value reads them again. */ check: unknown };

/** The tastings of one club that this person can see: what is still to come, and after a press what is over. */
export function ClubTastings(who: Who) {
  const [isOpen, setIsOpen] = useState(false), coming = useClubsRead({ view: "club_events", clubId: who.clubId, when: "coming" }, who.accountId, who.check);
  const { value, problem, read } = coming, moved = useContext(Moved);
  // A refusal is about the person or the club, and the page above says it. Tastings may also come later than clubs do.
  const unread = problem?.code === "unknown" ? problem : null, isShown = value !== null || unread !== null;
  const drawn = JSON.stringify([value, unread?.words]);
  useLayoutEffect(() => { moved(); }, [moved, drawn]);
  if (!isShown) return null;
  return (
    <section className={CARD}>
      <h2 tabIndex={-1} className="font-serif text-subheading focus-ring">Tastings</h2>
      {value?.rows.length === 0 ? <p className="mt-sm text-control text-ink-soft">No tastings are planned.</p> : null}
      {unread && !unread.ofMore ? <div className="mt-sm"><ClubsProblem problem={unread} of="tastings" onRetry={() => void read()} /></div> : null}
      <ClubList list={coming} keyOf={(event) => event.eventId} more="Show more tastings">{(event) => <EventLink event={event} />}</ClubList>
      {isOpen ? <PastTastings {...who} /> : value ? <div className="mt-md"><PressButton onClick={() => setIsOpen(true)}>Show past tastings</PressButton></div> : null}
    </section>
  );
}

function PastTastings({ clubId, accountId, check }: Who) {
  const past = useClubsRead({ view: "club_events", clubId, when: "past" }, accountId, check), { value, problem, busy, read } = past, moved = useContext(Moved);
  const said = value === null ? (busy ? "Loading…" : "") : value.rows.length === 0 ? "There are no past tastings yet." : "";
  const drawn = JSON.stringify([value, said, problem?.words]);
  useLayoutEffect(() => { moved(); }, [moved, drawn]);
  // The button that was pressed goes, so the reader goes on here.
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus({ preventScroll: true }); }, []);
  return (
    <div className="mt-lg">
      <h3 ref={title} tabIndex={-1} className="text-body-lg font-semibold focus-ring">Past tastings</h3>
      <p role="status" className="mt-sm text-control text-ink-soft empty:hidden">{said}</p>
      {problem && !problem.ofMore ? <div className="mt-sm"><ClubsProblem problem={problem} of="past tastings" onRetry={() => void read()} /></div> : null}
      <ClubList list={past} keyOf={(event) => event.eventId} more="Show more past tastings">{(event) => <EventLink event={event} />}</ClubList>
    </div>
  );
}
