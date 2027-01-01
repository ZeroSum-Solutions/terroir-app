"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { CLUB_REPORT_DAYS, clubsQuerySchema, eventsQuerySchema, type Seat } from "@/domains/pilot/clubs/port";
import { askForAge } from "@/lib/pilot/age-visit";
import { guarded } from "@/lib/pilot/guarded-link";

import { signInTo } from "../../people/people-api";
import { useFocusTrail } from "../../people/use-focus-trail";
import { focusIsFree } from "../../safety/free-focus";
import { ReportButton } from "../../safety/report-button";
import { Moved, usePressGuard } from "../../safety/settled-press";
import { CARD } from "../../setup/setup-api";
import type { Command, Read } from "../clubs-api";
import { ClubsProblem, ClubsReader, WORDS_KEPT } from "../clubs-reader";
import { clubHref, CLUBS_HOME } from "../clubs-words";
import styles from "../clubs.module.css";
import { dayWords, eventHref, hoursWords, isOver, seatsWords, stageWords } from "../events-words";
import { useClubsCommand } from "../use-clubs-command";
import { useClubsRead, type ClubsReading } from "../use-clubs-read";
import { useLastDone } from "../use-last-done";
import { MINUTE, useMinute } from "../use-minute";
import { EventGuests } from "./event-guests";
import { EventWines } from "./event-wines";
import { PlanEvent } from "./write-event";
import { YourSeat } from "./your-seat";

/** One tasting, by the `id` in the address. With only a `club`: a form for a new one of that club. */
export function EventScreen() {
  const params = useSearchParams(), eventId = params?.get("id") ?? "", clubId = params?.get("club") ?? "";
  // The next page says that it was planned.
  const [planned, setPlanned] = useState<string | null>(null);
  if (!eventId && clubsQuerySchema.safeParse({ view: "club", clubId }).success) {
    return <ClubsReader isForm after={WORDS_KEPT}>{(accountId, check) => <PlanEvent key={`${accountId} ${clubId}`} clubId={clubId} accountId={accountId} check={check} onPlanned={setPlanned} />}</ClubsReader>;
  }
  if (!eventsQuerySchema.safeParse({ view: "event", eventId }).success) {
    return <div className="grid gap-md"><h1 className="font-serif">Tasting</h1><p className="text-control">This link doesn’t lead to a tasting.</p><AllClubs /></div>;
  }
  return (
    <ClubsReader>
      {(accountId, check) => <Tasting key={`${accountId} ${eventId}`} eventId={eventId} accountId={accountId} check={check} isNew={planned === eventId} onTold={() => setPlanned(null)} />}
    </ClubsReader>
  );
}

type Event = Read<"event">;
/** The parts of the page where something can be done. Each says itself what came of it. */
type Part = "seat" | "run" | "guests";
/** The last thing that the person did. `seat`: where they stand now. `saved`: the version of the tasting that they made. */
type Done = { part: Part; words: string; seat?: Seat; saved?: number };

function Tasting({ eventId, accountId, check, isNew, onTold }: {
  eventId: string; accountId: string | null; check: number; /** The reader planned it just now, and hasn't been told. */ isNew: boolean; onTold: () => void;
}) {
  const reading = useClubsRead({ view: "event", eventId }, accountId, check), { value: event, problem } = reading;
  const lastDone = useLastDone<Done>(check, event), { done } = lastDone;
  useEffect(() => {
    if (!isNew || event === null) return;
    done({ part: "run", words: "The tasting is planned.", saved: event.eventVersion });
    onTold();
  }, [isNew, event, done, onTold]);
  const router = useRouter(), code = problem?.code;
  useEffect(() => { askForAge(code, router); }, [code, router]);
  return <TastingPage eventId={eventId} accountId={accountId} check={check} reading={reading} lastDone={lastDone} />;
}

function TastingPage({ eventId, accountId, check, reading: { value: event, mark, problem, busy, read }, lastDone: { last, isFresh, isOld, done, drop } }: {
  eventId: string; accountId: string | null; check: number; reading: ClubsReading<"event">; lastDone: ReturnType<typeof useLastDone<Done>>;
}) {
  const code = problem?.code, isGone = code === "EVENTS_NOT_FOUND", line = useRef<HTMLParagraphElement>(null);
  // The way on stays while that is asked again, and without an answer: a report may be open there, with words in it.
  const [wasGone, setWasGone] = useState(isGone), staysGone = isGone || (wasGone && (busy || code === "unknown"));
  if (staysGone !== wasGone) setWasGone(staysGone);
  const now = useMinute(), stage = event && stageWords(event, now), isPast = event !== null && (event.state === "cancelled" || isOver(event, now));
  // What people can do changes at its start and at its end, so the page asks again then, and twice more: this device's clock may be ahead.
  const before = useRef(now);
  useEffect(() => {
    const turns = event === null || event.state === "cancelled" ? [] : [event.time.startsAt, event.time.endsAt].map(Date.parse);
    if (before.current !== now && turns.some((time) => before.current < time + 2 * MINUTE && time <= now)) void read();
    before.current = now;
  }, [event, now, read]);
  const reread = () => void read(), sender = useClubsCommand(accountId ?? "", { shows: isGone ? "gone" : event, reread, check });
  const [pressed, setPressed] = useState<Part | null>(null);
  const senderOf = (part: Part) => ({ ...sender, problem: pressed === part ? sender.problem : null, send: <C extends Command>(command: C) => { drop(); setPressed(part); return sender.send(command); } });
  // The words stand as long as the tasting doesn't say otherwise.
  const isSaid = last !== null && isFresh && (isOld || last.seat === undefined || (event?.me?.seat ?? "none") === last.seat);
  const words = !isSaid ? "" : last.saved !== undefined && event !== null && event.eventVersion < last.saved ? `${last.words} This page still shows the tasting as it was.` : last.words;
  const said = last?.part === "guests" ? "" : words;
  const { moved, settledPress } = usePressGuard(), drawn = JSON.stringify([event, stage, words, problem?.words, sender.problem?.words]);
  useLayoutEffect(() => { moved(); }, [moved, drawn]);
  // The button that was pressed goes, so the reader goes on at what it did.
  useEffect(() => { if (last && last.part !== "guests" && focusIsFree(null, line.current)) line.current?.focus(); }, [last]);
  // What had the focus may go with the tasting.
  useEffect(() => { if (isGone && focusIsFree(null, line.current)) line.current?.focus(); }, [isGone]);
  const trail = useFocusTrail();
  // Sending again finds it out and reads the tasting too, so one notice says that there was no answer.
  // The part where it was pressed may be gone by now: the tasting is over, or they aren't in the club any more.
  const isIn = event?.me?.place === "organiser" || event?.me?.place === "member";
  const isLoose = event === null ? sender.problem?.code !== code : pressed === "seat" ? isPast || !isIn : pressed === "guests" && event.me?.place !== "organiser" && !(isIn && event.me?.seat === "going");
  const isUnread = problem !== null && !isGone && !(code === "unknown" && sender.problem?.code === "unknown");
  return (
    // One tree whether there is a tasting or not, so the title and the line below it keep the focus.
    <div tabIndex={-1} className="grid gap-lg outline-none" onClickCapture={settledPress} {...trail}>
      <header className={styles.head}>
        <h1 tabIndex={-1} className={`${event ? styles.name : ""} font-serif focus-ring`}>{event ? <bdi>{event.title}</bdi> : "Tasting"}</h1>
        {event ? <ClubOf event={event} /> : null}
      </header>
      <p ref={line} role="status" tabIndex={-1} className="text-control font-medium empty:hidden focus-ring">{said || (isGone ? problem!.words : event || problem ? "" : "Loading…")}</p>
      {isUnread ? <ClubsProblem problem={problem} onRetry={reread} /> : null}
      {sender.problem && isLoose ? <ClubsProblem problem={sender.problem} /> : null}
      {event ? (
        <>
          <WhenAndWhere event={event} stage={stage} isPast={isPast} />
          {isPast ? null : (
            <YourSeat
              event={event} accountId={accountId} clock={now} now={isOld && last?.seat ? last.seat : null} onAsk={() => { drop(); reread(); }}
              sender={senderOf("seat")} onDone={(words, seat) => { done({ part: "seat", words, seat }); reread(); }}
            />
          )}
          {event.about ? <p className={`${styles.written} text-body`}>{event.about}</p> : null}
          <EventWines event={event} />
          <Moved value={moved}>
            {mark && accountId !== null ? (
              <EventGuests
                event={event} mark={mark} accountId={accountId} sender={senderOf("guests")} isPast={isPast}
                said={last?.part === "guests" ? words : ""} onDone={(words) => { done({ part: "guests", words }); reread(); }}
              />
            ) : null}
          </Moved>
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

function WhenAndWhere({ event, stage, isPast }: { event: Event; stage: string | null; /** It is over or cancelled, so nobody needs the address. */ isPast: boolean }) {
  const { time, area, address, me } = event;
  return (
    <section className={CARD}>
      <h2 tabIndex={-1} className="font-serif text-subheading focus-ring">When and where</h2>
      <div className="mt-sm grid gap-sm text-control">
        {stage ? <p className="font-medium">{stage}</p> : null}
        <p><span className="block text-body-lg font-semibold">{dayWords(time.startsLocal)}</span>{hoursWords(time)}</p>
        {area ? <p className="wrap-anywhere"><bdi>{area}</bdi></p> : null}
        {address ? <p className={styles.written}>{address}</p> : isPast ? null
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
