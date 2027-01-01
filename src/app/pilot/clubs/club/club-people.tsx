"use client";

import { useContext, useEffect, useEffectEvent, useLayoutEffect, useReducer, useRef, useState } from "react";
import Link from "next/link";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { type CLUB_LISTS, type ClubsRead } from "@/domains/pilot/clubs/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { useFocusTrail } from "../../people/use-focus-trail";
import { Moved, usePressGuard } from "../../safety/settled-press";
import { CARD } from "../../setup/setup-api";
import { ClubList } from "../club-list";
import { ClubsProblem } from "../clubs-reader";
import { clubHref } from "../clubs-words";
import { useMayGoOn } from "../last-press";
import { useClubsCommand } from "../use-clubs-command";
import { useClubsRead, type ReadProblem } from "../use-clubs-read";
import { useActed, useLastDone } from "../use-last-done";
import { FindPerson } from "./find-person";
import { PersonRow, STOPPED, type PersonOnList } from "./person-row";

type List = (typeof CLUB_LISTS)[number];
/** `about` is left out in a closed club, where nobody comes in any more. */
const LIST_WORDS: Record<List, { title: string; about?: string; more: string }> = {
  asked: { title: "Asking to join", more: "Show more people who ask" },
  members: { title: "Who is in", more: "Show more members" },
  invited: { title: "Invited", about: "They haven’t answered yet.", more: "Show more invites" },
  removed: { title: "Out of the club", about: "They can come back only if you invite them.", more: "Show more people" },
};
const idOf = ({ person }: PersonOnList) => (person.state === "former" ? null : person.memberId);

/** Who is in a club, and for an organiser who asks, who is invited and who is out. */
export function ClubPeople({ club, problem, accountId, check, onRead }: {
  club: ClubsRead<"club">; /** The club may be old: it couldn't be read again. */ problem: ReadProblem | null; accountId: string; check: number; /** Reads the club again. */ onRead: () => Promise<void>;
}) {
  const { clubId, me } = club, href = clubHref(clubId), isIn = me?.place === "member" || me?.place === "organiser", runsIt = me?.place === "organiser";
  const { last, isFresh, done, drop } = useLastDone<{ list: List; said: string }>(check, club), said = isFresh ? last : null;
  const [turn, setTurn] = useState(0);
  // Where the last press was, how many there were, and how many of them on the lists.
  const [pressed, setPressed] = useState<{ on: List | null; count: number; onLists: number }>({ on: null, count: 0, onLists: 0 });
  const [ranIt, setRanIt] = useState(runsIt);
  if (runsIt && !ranIt) setRanIt(true);
  const { moved, settledPress } = usePressGuard(), drawn = JSON.stringify([me, problem?.words]);
  useLayoutEffect(() => { moved(); }, [moved, drawn]);
  // A command moves a person from one list to another, or takes the role from the reader, so the club comes first.
  const again = () => void onRead().then(() => setTurn((now) => now + 1));
  // A list was refused because the reader doesn't run the club, though the club names them. So the club is read again, once in a
  // visit, and says how it is. Each list says it only when the club has come again and still doesn't.
  const askedIn = useRef<number | null>(null), [doubted, setDoubted] = useState<object | null>(null), isOld = doubted === club;
  function doubt() {
    if (askedIn.current === check) return;
    askedIn.current = check;
    setDoubted(club);
    again();
  }
  const lists: List[] = runsIt ? ["asked", "members", "invited", "removed"] : ["members"], trail = useFocusTrail();
  // A list that changes by itself may have had the focus. The trail looks for another place each time that this page is drawn. One
  // trail for all lists: it knows when the reader pressed something in another part.
  const [, redraw] = useReducer((times: number) => times + 1, 0);
  return (
    <Moved value={moved}>
      <div tabIndex={-1} className="grid gap-lg outline-none" onClickCapture={settledPress} {...trail}>
        <header className="grid justify-items-start gap-sm">
          <h1 tabIndex={-1} className="font-serif focus-ring">Members</h1>
          <Link href={href} onClick={guarded(href)} className={SECONDARY_LINK}><span>Back to <bdi className="wrap-anywhere">{club.name}</bdi></span></Link>
        </header>
        {problem ? <ClubsProblem problem={problem} of="the club" onRetry={again} /> : null}
        {/* The other lists went, and what was said on them. */}
        {ranIt && isIn && !runsIt && said?.said !== STOPPED ? <p role="status" className="text-control font-medium">You don’t run this club any more, so you see only who is in it.</p> : null}
        {club.closed ? <p role="status" className="text-control font-medium">This club is closed, so nobody new can come in.</p> : null}
        {me?.can.includes("invite") ? (
          <FindPerson
            clubId={clubId} accountId={accountId} myId={me.memberId} since={`${check} ${pressed.onLists}`}
            onInvite={() => { drop(); setPressed(({ count, onLists }) => ({ on: null, count: count + 1, onLists })); }} onInvited={again}
          />
        ) : null}
        {isIn ? lists.map((list) => (
          <People
            key={list} list={list} clubId={clubId} accountId={accountId} myId={me.memberId} isClosed={club.closed} visit={check} turn={turn} said={said?.list === list ? said.said : ""}
            others={pressed.on === list ? null : pressed.count} isOld={isOld} onDoubt={doubt} again={again} onPress={() => { drop(); setPressed(({ count, onLists }) => ({ on: list, count: count + 1, onLists: onLists + 1 })); }}
            onDone={(words) => { done({ list, said: words }); again(); }} onDrawn={redraw}
          />
        )) : <p className="text-control">Only members of this club can see who is in it.</p>}
      </div>
    </Moved>
  );
}

function People({ list, clubId, accountId, myId, isClosed, visit, turn, said, others, isOld, onDoubt, again, onPress, onDone, onDrawn }: {
  list: List; clubId: string; accountId: string; myId: string; isClosed: boolean; visit: number; /** Grows after each command. */ turn: number; said: string;
  /** Null while the last press was here. Then another number after each press somewhere else. */ others: number | null;
  /** What the club says of the reader may be old. */ isOld: boolean; /** The list was refused to somebody who runs the club. */ onDoubt: () => void; /** Reads the club and its lists again. */ again: () => void; onPress: () => void; onDone: (said: string) => void; /** The list changed, came or went. */ onDrawn: () => void;
}) {
  const people = useClubsRead({ view: "people", clubId, list }, accountId, `${visit} ${turn}`), { value, mark, problem, busy, read } = people;
  const sender = useClubsCommand(accountId, { shows: mark, reread: again, check: visit }), refused = sender.problem;
  const [open, setOpen] = useState<string | null>(null), [pressed, setPressed] = useState<string | null>(null);
  // Where somebody stood on the list when something was done about them, and who else that was since it was read.
  const { last, done } = useLastDone<{ index: number }>(null, mark), { isActed, act } = useActed(mark);
  const section = useRef<HTMLElement>(null), acted = useRef<{ id: string | null; index: number } | null>(null), moved = useContext(Moved), mayGoOn = useMayGoOn();
  const rows = value?.rows ?? [], ids = rows.map(idOf), { title, about, more } = LIST_WORDS[list];
  // A refusal goes with a press somewhere else, but not one that comes only after it.
  const [seen, setSeen] = useState(others);
  if (seen !== others) {
    setSeen(others);
    sender.forget();
  }
  // Somebody who left and came back doesn't find their box still open.
  if (open !== null && value && !ids.includes(open)) setOpen(null);
  const [wasShown, setWasShown] = useState(false), isAgain = wasShown && value === null && busy;
  const isRefused = problem?.code === "CLUBS_NOT_ORGANISER", isAsked = problem !== null && !(isRefused && isOld), doubt = useEffectEvent(onDoubt);
  useLayoutEffect(() => { if (isRefused) doubt(); }, [isRefused]);
  // A list whose last row went stays for the answer to a press on it.
  const isShown = list === "members" || rows.length > 0 || said !== "" || isAsked || refused !== null || isAgain || sender.busy !== null;
  if (isShown !== wasShown) setWasShown(isShown);
  // Only what is drawn counts: a read that says the same moves nothing.
  const drawn = JSON.stringify([value, open, said, refused?.words, problem?.words, isAgain]);
  useLayoutEffect(() => { moved(); }, [moved, drawn]);

  // The pressed button went with its row, or came back as another one. The reader goes on where that row was, unless they went on
  // to another one, or pressed something in another part of the page.
  useEffect(() => {
    const from = acted.current;
    if (!from || !value) return;
    acted.current = null;
    if (!mayGoOn(section.current, section.current)) return;
    const items = section.current?.querySelectorAll<HTMLElement>("li") ?? [], at = value.rows.findIndex((row) => idOf(row) === from.id);
    const next = items[at < 0 ? Math.min(from.index, items.length - 1) : at] ?? section.current?.querySelector("h2");
    next?.focus({ preventScroll: true });
    // Another list may have come above this one.
    next?.scrollIntoView?.({ block: "nearest" });
  }, [value, mayGoOn]);
  useEffect(() => { onDrawn(); }, [onDrawn, drawn]);

  if (!isShown) return null;
  return (
    <section ref={section} tabIndex={-1} className={`${CARD} focus-ring`}>
      <h2 tabIndex={-1} className="font-serif text-subheading focus-ring">{title}</h2>
      {about && !isClosed && rows.length > 0 ? <p className="mt-xs text-control text-ink-soft">{about}</p> : null}
      {/* Heard from here, and seen where the row was, which can be far down. */}
      <p role="status" className={said && rows.length > 0 ? "sr-only" : "mt-sm text-control font-medium empty:hidden"}>{said || (value || problem ? "" : "Loading…")}</p>
      {/* About somebody whose row has gone. */}
      {refused && !ids.includes(pressed) ? <div className="mt-sm"><ClubsProblem problem={refused} /></div> : null}
      {problem && isAsked && !problem.ofMore ? <div className="mt-sm"><ClubsProblem problem={problem} of={title} onRetry={() => void read()} /></div> : null}
      <ClubList list={people} keyOf={(row) => idOf(row) ?? row.since} more={more}>
        {(row) => {
          const id = idOf(row), index = rows.indexOf(row);
          return (
            <>
              {said && last && index === Math.min(last.index, rows.length - 1) ? <p aria-hidden="true" className="pt-xs font-medium">{said}</p> : null}
              <PersonRow
                // What an old read allows about somebody may be gone since the last press.
                row={isActed(id) ? { ...row, can: [] } : row}
                clubId={clubId} isMe={id === myId} problem={pressed === id ? refused : null} isOpen={open !== null && open === id} onOpen={(isOpen) => { if (isOpen) acted.current = null; setOpen(isOpen ? id : null); }}
                sender={{ ...sender, send: (command) => { acted.current = null; setPressed(id); onPress(); return sender.send(command); } }}
                onDone={(words) => { acted.current = { id, index }; done({ index }); act(id); onDone(words); }}
              />
            </>
          );
        }}
      </ClubList>
    </section>
  );
}
