"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { CLUB_REPORT_DAYS, eventsQuerySchema } from "@/domains/pilot/clubs/port";
import { askForAge } from "@/lib/pilot/age-visit";
import { guarded } from "@/lib/pilot/guarded-link";

import { signInTo } from "../../people/people-api";
import { useFocusTrail } from "../../people/use-focus-trail";
import { focusIsFree } from "../../safety/free-focus";
import { ReportButton } from "../../safety/report-button";
import { useSettledPress } from "../../safety/settled-press";
import { CARD } from "../../setup/setup-api";
import type { Read } from "../clubs-api";
import { ClubsProblem, ClubsReader } from "../clubs-reader";
import { clubHref, CLUBS_HOME } from "../clubs-words";
import styles from "../clubs.module.css";
import { dayWords, eventHref, hoursWords, seatsWords, stageWords } from "../events-words";
import { useClubsRead } from "../use-clubs-read";
import { MINUTE, useMinute } from "../use-minute";
import { EventWines } from "./event-wines";

/** One tasting, by the `id` in the address. */
export function EventScreen() {
  const eventId = useSearchParams()?.get("id") ?? "";
  if (!eventsQuerySchema.safeParse({ view: "event", eventId }).success) {
    return <div className="grid gap-md"><h1 className="font-serif">Tasting</h1><p className="text-control">This link doesn’t lead to a tasting.</p><AllClubs /></div>;
  }
  return <ClubsReader>{(accountId, check) => <Tasting key={`${accountId} ${eventId}`} eventId={eventId} accountId={accountId} check={check} />}</ClubsReader>;
}

type Event = Read<"event">;

function Tasting({ eventId, accountId, check }: { eventId: string; accountId: string | null; check: number }) {
  const { value: event, problem, busy, read } = useClubsRead({ view: "event", eventId }, accountId, check);
  const router = useRouter(), code = problem?.code, isGone = code === "EVENTS_NOT_FOUND", line = useRef<HTMLParagraphElement>(null);
  useEffect(() => { askForAge(code, router); }, [code, router]);
  // The way on stays while that is asked again, and without an answer: a report may be open there, with words in it.
  const [wasGone, setWasGone] = useState(isGone), staysGone = isGone || (wasGone && (busy || code === "unknown"));
  if (staysGone !== wasGone) setWasGone(staysGone);
  const now = useMinute(), stage = event && stageWords(event, now);
  // What people can do changes at its start and at its end, so the page asks again then, and twice more: this device's clock may be ahead.
  const before = useRef(now);
  useEffect(() => {
    const turns = event === null || event.state === "cancelled" ? [] : [event.time.startsAt, event.time.endsAt].map(Date.parse);
    if (before.current !== now && turns.some((time) => before.current < time + 2 * MINUTE && time <= now)) void read();
    before.current = now;
  }, [event, now, read]);
  const settledPress = useSettledPress(JSON.stringify([event, stage, problem?.words]));
  // What had the focus may go with the tasting.
  useEffect(() => { if (isGone && focusIsFree(null, line.current)) line.current?.focus(); }, [isGone]);
  const trail = useFocusTrail();
  return (
    // One tree whether there is a tasting or not, so the title and the line below it keep the focus.
    <div tabIndex={-1} className="grid gap-lg outline-none" onClickCapture={settledPress} {...trail}>
      <header className={styles.head}>
        <h1 tabIndex={-1} className={`${event ? styles.name : ""} font-serif focus-ring`}>{event ? <bdi>{event.title}</bdi> : "Tasting"}</h1>
        {event ? <ClubOf event={event} /> : null}
      </header>
      <p ref={line} role="status" tabIndex={-1} className="text-control font-medium empty:hidden focus-ring">{isGone ? problem!.words : event || problem ? "" : "Loading…"}</p>
      {problem && !isGone ? <ClubsProblem problem={problem} onRetry={() => void read()} /> : null}
      {event ? (
        <>
          <WhenAndWhere event={event} stage={stage} isOpen={event.state === "planned" && Date.parse(event.time.endsAt) > now} />
          {event.about ? <p className={`${styles.written} text-body`}>{event.about}</p> : null}
          <EventWines event={event} />
          <div><ReportButton item={{ kind: "club_event", id: eventId }} accountId={accountId} /></div>
        </>
      ) : null}
      {staysGone ? <NoTasting eventId={eventId} accountId={accountId} /> : null}
    </div>
  );
}

function ClubOf({ event: { clubId, clubName } }: { event: Event }) {
  const href = clubHref(clubId);
  return <p className="mt-sm text-control text-ink-soft">A tasting of <Link href={href} onClick={guarded(href)} className="inline-flex min-h-11 items-center font-medium text-ink underline wrap-anywhere focus-ring"><bdi>{clubName}</bdi></Link></p>;
}

function WhenAndWhere({ event, stage, isOpen }: { event: Event; stage: string | null; /** It isn't over or cancelled, so somebody may still need the address. */ isOpen: boolean }) {
  const { time, area, address, me } = event;
  return (
    <section className={CARD}>
      <h2 tabIndex={-1} className="font-serif text-subheading focus-ring">When and where</h2>
      <div className="mt-sm grid gap-sm text-control">
        {stage ? <p className="font-medium">{stage}</p> : null}
        <p><span className="block text-body-lg font-semibold">{dayWords(time.startsLocal)}</span>{hoursWords(time)}</p>
        {area ? <p className="wrap-anywhere"><bdi>{area}</bdi></p> : null}
        {address ? <p className={styles.written}>{address}</p> : !isOpen ? null
          : <p className="text-ink-soft">{me?.place === "organiser" || me?.seat === "going" ? "There is no address yet." : "If there is an address, it shows here to people who have a seat."}</p>}
        <p>{seatsWords(event)}</p>
      </div>
    </section>
  );
}

/** The ways on from a tasting that can't be found. They are the same for every such address, so they tell nobody that there is one. */
function NoTasting({ eventId, accountId }: { eventId: string; accountId: string | null }) {
  return (
    <div className="grid justify-items-start gap-md text-control">
      {accountId === null ? (
        <>
          <p>If you’re in the club that plans it, sign in to see it.</p>
          {/* Plain link: /login is a document-only entrance. */}
          <a href={signInTo(eventHref(eventId))} className={SECONDARY_LINK}>Sign in</a>
        </>
      ) : null}
      <AllClubs />
      {accountId === null ? null : (
        <div>
          <p>If you’re a member of Terroir and somebody else ended your place in that club in the last {CLUB_REPORT_DAYS} days, you can still report this tasting.</p>
          <ReportButton item={{ kind: "club_event", id: eventId }} accountId={accountId} />
        </div>
      )}
    </div>
  );
}

function AllClubs() {
  return <div><Link href={CLUBS_HOME} onClick={guarded(CLUBS_HOME)} className={SECONDARY_LINK}>All clubs</Link></div>;
}
