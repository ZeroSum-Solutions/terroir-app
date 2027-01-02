"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { WrittenText } from "@/components/terroir-ui/written-text";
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
import { dayWords, eventHref, hoursWords, isOver, isStarted, seatsWords, stageWords } from "../events-words";
import type { FormFrame } from "../sent-form";
import { useClubsCommand, type EventChange } from "../use-clubs-command";
import { useClubsRead, type ClubsReading } from "../use-clubs-read";
import { useLastDone } from "../use-last-done";
import { MINUTE, useMinute } from "../use-minute";
import { hasKeptEvent } from "./event-form";
import { EventGuests } from "./event-guests";
import { EventWines } from "./event-wines";
import { LostNotes } from "./lost-notes";
import { useNoteDrafts } from "./note-drafts";
import { PourNotes } from "./pour-notes";
import { RunTasting } from "./run-tasting";
import { RunWines, ShowWine } from "./show-wines";
import { EditEvent, PlanEvent } from "./write-event";
import { YourSeat } from "./your-seat";

/** One tasting, by the `id` in the address, with `show=edit` its form, and with `show=wines` its list of wines to change. With only a `club`: a form for a new one of that club. */
export function EventScreen() {
  const params = useSearchParams(), eventId = params?.get("id") ?? "", clubId = params?.get("club") ?? "", show = params?.get("show");
  // The next page says that it was planned.
  const [planned, setPlanned] = useState<string | null>(null);
  if (!eventId && clubsQuerySchema.safeParse({ view: "club", clubId }).success) {
    return <ClubsReader isForm after={WORDS_KEPT}>{(accountId, check) => <PlanEvent key={`${accountId} ${clubId}`} clubId={clubId} accountId={accountId} check={check} onPlanned={setPlanned} />}</ClubsReader>;
  }
  if (!eventsQuerySchema.safeParse({ view: "event", eventId }).success) {
    return <div className="grid gap-md"><h1 className="font-serif">Tasting</h1><p className="text-control">This link doesn’t lead to a tasting.</p><AllClubs /></div>;
  }
  return (
    <ClubsReader isForm={show !== "wines"} after={show === "edit" ? WORDS_KEPT : show === "wines" ? LIST_LOST : NOTE_KEPT}>
      {(accountId, check) => <Tasting key={`${accountId} ${eventId}`} eventId={eventId} accountId={accountId} check={check} show={show} isNew={planned === eventId} onTold={() => setPlanned(null)} />}
    </ClubsReader>
  );
}
const LIST_LOST = "Sign in again, then check the list. What you changed may not be saved.", NOTE_KEPT = "Sign in again to go on. If you were writing a note, your words are still here.";

type Event = Read<"event">;
/** The parts of the page where something can be done. Each says itself what came of it. */
type Part = "seat" | "run" | "guests" | "wines";
/** These say it in their own section. */
const APART: readonly Part[] = ["guests", "wines"];
/** The last thing that the person did. `seat`: where they stand now. `saved`: the version of the tasting that they made. */
type Done = { part: Part; words: string; seat?: Seat; saved?: number };

function Tasting({ eventId, accountId, check, show, isNew, onTold }: {
  eventId: string; accountId: string | null; check: number; show: string | null | undefined; /** The reader planned it just now, and hasn't been told. */ isNew: boolean; onTold: () => void;
}) {
  const reading = useClubsRead({ view: "event", eventId }, accountId, check), { value: event, problem, read } = reading;
  const lastDone = useLastDone<Done>(check, event), { last, done, drop } = lastDone;
  useEffect(() => {
    if (!isNew || event === null) return;
    done({ part: "run", words: "The tasting is planned.", saved: event.eventVersion });
    onTold();
  }, [isNew, event, done, onTold]);
  const router = useRouter(), code = problem?.code, form = accountId !== null && (show === "edit" || show === "wines") ? show : null;
  useEffect(() => { askForAge(code, router); }, [code, router]);

  const [shown, setShown] = useState(show), [opened, setOpened] = useState<Event | null>(null);
  if (shown !== show) {
    setShown(show);
    // Whoever goes to the form has read what was said. Only a change to the tasting is told on the next page.
    if ((shown !== "edit" && shown !== "wines") || last?.saved === undefined) drop();
    setOpened(null);
  }
  // The tasting as its form was opened. The form stays with what was typed in it, whatever becomes of the tasting.
  // It opens from the newest read, or a change that was just saved would seem lost.
  const isRead = event !== null && !problem && !reading.busy;
  // Words from before show also to somebody who can't change it any more, to copy them or to hear if they were saved.
  const opens = form !== null && opened === null && isRead && (event.me?.can.includes(form) || (form === "edit" && hasKeptEvent(accountId!, eventId)));
  if (opens) setOpened(event);
  const onSaved = (part: Part, words: string): FormFrame<EventChange>["onSaved"] => async (saved, isHere) => {
    // First the change itself, or the words about it would stand beside what the tasting was before.
    await read();
    done({ part, words, saved: "eventVersion" in saved ? saved.eventVersion : undefined });
    if (isHere()) router.replace(eventHref(eventId));
  };
  // Each part has its own title, and the one that says "Loading…" may have the focus when the other takes its place.
  const trail = useFocusTrail();

  return (
    <div tabIndex={-1} className="outline-none" {...trail}>
      {form && (opened || event) ? (
        <EditEvent
          key={form} form={form} eventId={eventId} reading={reading} opened={opened} accountId={accountId!} onNewest={() => setOpened(event)}
          onSaved={form === "edit" ? onSaved("run", "Your changes are saved.") : onSaved("wines", "The list is saved.")}
        />
      ) : <TastingPage eventId={eventId} accountId={accountId} check={check} reading={reading} lastDone={lastDone} />}
    </div>
  );
}

function TastingPage({ eventId, accountId, check, reading: { value: event, mark, problem, busy, read }, lastDone: { last, isFresh, isOld, done, drop } }: {
  eventId: string; accountId: string | null; check: number; reading: ClubsReading<"event">; lastDone: ReturnType<typeof useLastDone<Done>>;
}) {
  const code = problem?.code, isGone = code === "EVENTS_NOT_FOUND", line = useRef<HTMLParagraphElement>(null);
  // The way on stays while that is asked again, and without an answer: a report may be open there, with words in it.
  const [wasGone, setWasGone] = useState(isGone), staysGone = isGone || (wasGone && (busy || code === "unknown"));
  if (staysGone !== wasGone) setWasGone(staysGone);
  const now = useMinute(), stage = event && stageWords(event, now), isPast = event !== null && (event.state === "cancelled" || isOver(event, now)), hasStarted = event !== null && isStarted(event, now);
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
  const said = last && APART.includes(last.part) ? "" : words;
  const { moved, settledPress } = usePressGuard(), drawn = JSON.stringify([event, stage, words, problem?.words, sender.problem?.words]);
  useLayoutEffect(() => { moved(); }, [moved, drawn]);
  // The button that was pressed goes, so the reader goes on at what it did.
  useEffect(() => { if (last && !APART.includes(last.part) && focusIsFree(null, line.current)) line.current?.focus(); }, [last]);
  // What had the focus may go with the tasting.
  useEffect(() => { if (isGone && focusIsFree(null, line.current)) line.current?.focus(); }, [isGone]);
  // What the reader pressed may go with a draft, which only this page knows of. After the effects above, which know better.
  const trail = useFocusTrail();
  // Sending again finds it out and reads the tasting too, so one notice says that there was no answer.
  const mayWrite = event?.me?.can.includes("note") ?? false;
  // After a cancel nobody writes one, and those who took part can still read them.
  const mayRead = event?.state === "cancelled" && hasStarted && (event.me?.place === "organiser" || (event.me?.place === "member" && event.me.seat === "going"));
  const runsWines = event?.me?.can.includes("wines") ?? false;
  // What the old read offers there may be gone. What was saved by a form was read again before that.
  const isOldPart = (part: Part) => isOld && last?.part === part && last.saved === undefined, isOldList = isOldPart("wines");
  const { drafts, keep } = useNoteDrafts(accountId, eventId), canWrite = (pourId: string) => mayWrite && (event?.wines.some((pour) => pour.pourId === pourId) ?? false);
  // The part where it was pressed may be gone by now: the tasting is over, or they aren't in the club any more.
  const isIn = event?.me?.place === "organiser" || event?.me?.place === "member";
  const isLoose = event === null ? sender.problem?.code !== code : pressed === "seat" ? isPast || !isIn : pressed === "guests" && event.me?.place !== "organiser" && !(isIn && event.me?.seat === "going");
  const onWines = { sender: senderOf("wines"), onAsk: () => { drop(); reread(); }, onDone: (words: string) => { done({ part: "wines", words }); reread(); } };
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
      {event || isGone ? <LostNotes drafts={drafts} canWrite={canWrite} onDrop={(pourId) => keep(pourId, null)} /> : null}
      {event ? (
        <>
          <WhenAndWhere event={event} stage={stage} isPast={isPast} />
          {isPast ? null : (
            <YourSeat
              event={event} accountId={accountId} clock={now} now={isOld && last?.seat ? last.seat : null} onAsk={() => { drop(); reread(); }}
              sender={senderOf("seat")} onDone={(words, seat) => { done({ part: "seat", words, seat }); reread(); }}
            />
          )}
          {isOldPart("run") ? null : <RunTasting event={event} isStarted={hasStarted} sender={senderOf("run")} onAsk={() => { drop(); reread(); }} onDone={(words) => { done({ part: "run", words }); reread(); }} />}
          {event.about ? <WrittenText text={event.about} className={`${styles.written} text-body`} /> : null}
          <Moved value={moved}>
            <EventWines
              event={event} said={last?.part === "wines" ? words : ""} problem={pressed === "wines" ? sender.problem : null}
              below={runsWines ? <RunWines {...onWines} event={event} isOld={isOldList} /> : null}
            >
              {(pour, number) => (
                <div className="flex flex-wrap gap-xs py-xs empty:hidden">
                  {runsWines && pour.shownAt === null && !isOldList ? <ShowWine {...onWines} eventId={eventId} pour={pour} number={number} /> : null}
                  {accountId !== null && (mayWrite || mayRead) ? <PourNotes eventId={eventId} pour={pour} number={number} accountId={accountId} check={mark} mayWrite={mayWrite} draft={drafts[pour.pourId] ?? null} onDraft={(draft) => keep(pour.pourId, draft)} /> : null}
                </div>
              )}
            </EventWines>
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
        {address ? <WrittenText text={address} className={styles.written} /> : isPast ? null
          : <p className="text-ink-soft">{me?.place === "organiser" || me?.seat === "going" ? "There is no address yet." : "If there is an address, it shows here to people who have a seat."}</p>}
        {event.state === "cancelled" ? null : <p>{seatsWords(event, isPast)}</p>}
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
