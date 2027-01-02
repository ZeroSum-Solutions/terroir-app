"use client";

import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { EventsRead, GUEST_LISTS } from "@/domains/pilot/clubs/port";

import { Moved } from "../../safety/settled-press";
import { CARD } from "../../setup/setup-api";
import { AskFirst } from "../ask-first";
import type { Read } from "../clubs-api";
import { ClubList } from "../club-list";
import { ClubsProblem } from "../clubs-reader";
import { PersonName } from "../club/person-name";
import { CommandButton } from "../command-button";
import { useMayGoOn } from "../last-press";
import type { ClubsSender } from "../use-clubs-command";
import { useClubsRead, type Mark } from "../use-clubs-read";
import { useActed } from "../use-last-done";
import { guestFilterConfig } from "./event-list-filters";

type List = (typeof GUEST_LISTS)[number];
type Guest = EventsRead<"guests">["rows"][number];
type Props = {
  event: Read<"event">; /** When the tasting was read. The lists are read after it, each time. */ mark: Mark; accountId: string; sender: ClubsSender;
  /** It is over or cancelled. */ isPast: boolean; /** What the last press here did. */ said: string; onDone: (words: string) => void;
};
const idOf = ({ person }: Guest) => (person.state === "former" ? null : person.memberId);

/** Who has a seat, for those who have one too. An organiser sees who waits as well, and can keep somebody out. */
export function EventGuests(props: Props) {
  const { event: { me }, sender: { problem }, isPast, said } = props, runsIt = me?.place === "organiser", line = useRef<HTMLParagraphElement>(null), mayGoOn = useMayGoOn();
  // The button that was pressed goes, so the reader goes on at what it did.
  useEffect(() => { if (said && mayGoOn(line.current)) line.current?.focus(); }, [said, mayGoOn]);
  if (!runsIt && (me?.place !== "member" || me.seat !== "going")) return null;
  return (
    <section tabIndex={-1} className={`${CARD} focus-ring`}>
      <h2 tabIndex={-1} className="font-serif text-subheading focus-ring">{isPast ? "Who had a seat" : "Who is coming"}</h2>
      <p ref={line} role="status" tabIndex={-1} className="mt-sm text-control font-medium empty:hidden focus-ring">{said}</p>
      {problem ? <div className="mt-sm"><ClubsProblem problem={problem} /></div> : null}
      <Guests {...props} list="going" />
      {runsIt ? <><Guests {...props} list="waiting" /><Guests {...props} list="kept_out" /></> : null}
    </section>
  );
}

const WORDS: Record<List, { title?: string; /** Once it is over. */ past?: string; about?: string; of: string; more: string }> = {
  going: { of: "who has a seat", more: "Show more people with a seat" },
  waiting: { title: "Waiting for a seat", past: "Who waited for a seat", of: "who waits", more: "Show more people who wait" },
  kept_out: { title: "Kept out", about: "They’re still in the club. We don’t tell them.", of: "who is kept out", more: "Show more people who are kept out" },
};

function Guests({ event: { eventId }, mark, accountId, sender, list, isPast, onDone }: Props & { list: List }) {
  const guests = useClubsRead({ view: "guests", eventId, list }, accountId, mark), { value, problem, busy, read } = guests, moved = useContext(Moved);
  const { isActed, act } = useActed(guests.mark), { title, past = title, about, of, more } = WORDS[list], isEmpty = value?.rows.length === 0;
  const [query, setQuery] = useState("");
  const filter = useMemo(() => guestFilterConfig(list, isPast, query, setQuery), [list, isPast, query]);
  const isLoading = value === null && busy && list === "going", drawn = JSON.stringify([value, isLoading, problem?.words]);
  useLayoutEffect(() => { moved(); }, [moved, drawn]);
  if (list !== "going" && (value === null || isEmpty) && problem === null) return null;
  return (
    <div className={title ? "mt-lg" : undefined}>
      {title ? <h3 tabIndex={-1} className="text-body-lg font-semibold focus-ring">{isPast ? past : title}</h3> : null}
      {about && value ? <p className="mt-xs text-control text-ink-soft">{about}</p> : null}
      <p role="status" className="mt-sm text-control text-ink-soft empty:hidden">{isLoading ? "Loading…" : ""}</p>
      {isEmpty && list === "going" && query === "" ? <p className="mt-sm text-control text-ink-soft">{isPast ? "Nobody." : "Nobody yet."}</p> : null}
      {problem && !problem.ofMore ? <div className="mt-sm"><ClubsProblem problem={problem} of={of} onRetry={() => void read()} /></div> : null}
      <ClubList list={guests} keyOf={(row) => idOf(row) ?? row.since} more={more} filter={filter}>
        {(row) => {
          const id = idOf(row);
          return (
            <div className="flex flex-wrap items-center justify-between gap-x-sm gap-y-xs">
              <div className="min-w-0 flex-1 basis-40"><PersonName person={row.person} /></div>
              {/* What an old read allows about somebody may be gone since the last press. */}
              {row.canChange && id && !isActed(id) ? <Change {...{ eventId, list, sender, isPast }} person={row.person} memberId={id} onDone={(words) => { act(id); onDone(words); }} /> : null}
            </div>
          );
        }}
      </ClubList>
    </div>
  );
}

function Change({ eventId, list, memberId, person, isPast, sender, onDone }: Pick<Props, "isPast" | "sender" | "onDone"> & { eventId: string; list: List; memberId: string; person: Guest["person"] }) {
  const isNamed = person.state === "member", label = isNamed ? person.displayName : "somebody whose name is hidden", name = isNamed ? `\u2068${person.displayName}\u2069` : "this person";
  const keep = (out: boolean) => ({ kind: "keep_out", eventId, memberId, out }) as const;
  if (list === "kept_out") {
    return <CommandButton size="sm" sender={sender} command={keep(false)} aria-label={`Let in again: ${label}`} onDone={() => onDone(isNamed ? `${name} isn’t kept out any more.` : "They aren’t kept out any more.")}>Let in again</CommandButton>;
  }
  const loses = isPast ? "They can’t read or write notes here any more." : `They lose their ${list === "going" ? "seat" : "turn"} and can’t come to this tasting.`;
  return (
    <AskFirst size="sm" sender={sender} command={keep(true)} press="Keep out" label={label} about={`Keep ${name} out? ${loses} They stay in the club. We don’t tell them.`}
      yes="Keep out" no="Cancel" onDone={() => onDone(isNamed ? `${name} is kept out of this tasting.` : "They’re kept out of this tasting.")} />
  );
}
