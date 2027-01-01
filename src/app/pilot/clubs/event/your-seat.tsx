"use client";

import type { ReactNode } from "react";
import Link from "next/link";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import type { EventsResult, Seat } from "@/domains/pilot/clubs/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { signInTo } from "../../people/people-api";
import { CARD, PRIMARY_LINK } from "../../setup/setup-api";
import { AskFirst } from "../ask-first";
import type { Read } from "../clubs-api";
import { ClubsProblem } from "../clubs-reader";
import { clubHref } from "../clubs-words";
import { CommandButton } from "../command-button";
import { eventHref, isStarted, seatWords } from "../events-words";
import type { ClubsSender } from "../use-clubs-command";

type Props = {
  event: Read<"event">; accountId: string | null; /** The time of day on this device. */ clock: number; sender: ClubsSender; /** Reads the tasting again. */ onAsk: () => void;
  /** Where the last answer put the person, while the tasting hasn't been read since. */ now: Seat | null; onDone: (words: string, seat: Seat) => void;
};
const LABEL = "Your seat at this tasting", OFF = "Take me off the list", JOIN = "/pilot/people/join";

/** Whether the reader comes. Nothing shows once that can't change any more. */
export function YourSeat(props: Props) {
  const { event, accountId, clock } = props, { eventId, clubId, me } = event, isIn = me?.place === "member" || me?.place === "organiser";
  if (isIn) return <Mine {...props} me={me} />;
  if (isStarted(event, clock)) return null;
  // Plain link for the sign-in: /login is a document-only entrance.
  if (accountId === null) return <Way words="Sign in to come to this tasting."><a href={signInTo(eventHref(eventId))} className={PRIMARY_LINK}>Sign in</a></Way>;
  if (me === null) return <Way words="You need an active Terroir profile to come to this tasting."><Link href={JOIN} onClick={guarded(JOIN)} className={PRIMARY_LINK}>Set up or check your profile</Link></Way>;
  const href = clubHref(clubId);
  return <Way words="Only members of the club can come."><Link href={href} onClick={guarded(href)} className={SECONDARY_LINK}>Open the club</Link></Way>;
}

const Way = ({ words, children }: { words: string; children: ReactNode }) => <section className={CARD} aria-label={LABEL}><p className="text-control">{words}</p><div className="mt-md">{children}</div></section>;

function Mine({ event, me: { place, seat, can }, clock, sender, now, onAsk, onDone }: Props & { me: NonNullable<Read<"event">["me"]> }) {
  const { eventId, seats, going, waiting } = event, hasStarted = isStarted(event, clock);
  const box = `${CARD} grid gap-md text-control focus-ring`;
  // What the old read offers may be gone, so only what the answer said stands here until the next one.
  if (now !== null) return <section tabIndex={-1} className={box} aria-label={LABEL}><p className="font-semibold">{seatWords(now, event, clock)}</p></section>;
  const come = { kind: "answer_event", eventId, coming: true } as const, stay = { kind: "answer_event", eventId, coming: false } as const;
  const came = (result: EventsResult) => ("seat" in result && result.seat === "going" ? onDone("You’re coming. You have a seat.", "going") : onDone("All seats are taken, so you wait for one. We’ll tell you when you get it.", "waiting"));
  const left = () => onDone(hasStarted ? "You’re off the list." : "You’re not coming.", "none");
  const isFull = seats !== null && going + waiting >= seats, offersSeat = can.includes("come");
  // An organiser reads and writes notes without a seat.
  const about = hasStarted && seat === "going" ? `Take your name off the list? You can’t get your seat back${place === "organiser" ? "" : ", and you can’t read other people’s notes or write one any more"}.`
    : !hasStarted && seat === "going" && waiting > 0 ? "Give up your seat? Somebody who waits gets it. If you change your mind, you wait behind everybody else." : null;
  const isLate = seat === "none" && hasStarted && !offersSeat;
  if (isLate && !sender.problem) return null;
  return (
    <section tabIndex={-1} className={box} aria-label={LABEL}>
      {seat !== "none" ? <p className="font-semibold">{seatWords(seat, event, clock)}</p> : offersSeat || isLate ? null : <p>You can’t come to this tasting.</p>}
      {seat === "waiting" && !hasStarted ? <p>{offersSeat ? "A seat may be free now." : "We’ll tell you when you get one."}</p> : null}
      {seat === "none" && offersSeat && isFull ? <p>All seats are taken. You can wait for one, in the order in which people said yes.</p> : null}
      {sender.problem ? <ClubsProblem problem={sender.problem} /> : null}
      <div className="flex flex-wrap gap-xs not-has-[button]:hidden">
        {offersSeat ? <CommandButton tone="primary" sender={sender} command={come} onDone={came}>{seat === "waiting" ? "Take the seat" : isFull ? "Wait for a seat" : "I’m coming"}</CommandButton> : null}
        {!can.includes("stay_away") ? null : about ? <AskFirst sender={sender} command={stay} press={hasStarted ? OFF : "I can’t come"} about={about} yes={hasStarted ? "Take me off" : "Give it up"} no={hasStarted ? "Stay on it" : "Keep my seat"} onAsk={onAsk} onDone={left} />
          : <CommandButton sender={sender} command={stay} onDone={left}>{hasStarted ? OFF : seat === "waiting" ? "Stop waiting" : "I can’t come"}</CommandButton>}
      </div>
    </section>
  );
}
