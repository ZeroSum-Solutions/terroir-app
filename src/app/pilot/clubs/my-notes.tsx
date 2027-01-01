"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { EventsRead } from "@/domains/pilot/clubs/port";
import { wineWords } from "@/domains/pilot/wines/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { useFocusTrail } from "../people/use-focus-trail";
import { CARD } from "../setup/setup-api";
import { AskFirst } from "./ask-first";
import { ClubsProblem } from "./clubs-reader";
import { NoteBody } from "./event/note-body";
import { Opened } from "./event-list";
import { dayWords, wineHref } from "./events-words";
import { useMayGoOn } from "./last-press";
import { useClubsCommand, type ClubsSender } from "./use-clubs-command";
import { useClubsRead } from "./use-clubs-read";
import { useActed, useLastDone } from "./use-last-done";

type Who = { accountId: string; check: number };
type MyNote = EventsRead<"my_notes">["rows"][number];

/** Everything this person wrote at tastings, behind a press. They find it here also when they can't open the tasting any more. */
export function MyNotes(who: Who) {
  const [isOpen, setIsOpen] = useState(false), trail = useFocusTrail();
  return (
    <section tabIndex={-1} className={`${CARD} outline-none`} {...trail}>
      <h2 tabIndex={-1} className="font-serif text-subheading focus-ring">Your tasting notes</h2>
      {isOpen ? <Notes {...who} /> : <div className="mt-md"><PressButton onClick={() => setIsOpen(true)}>Show your notes</PressButton></div>}
    </section>
  );
}

function Notes({ accountId, check }: Who) {
  const list = useClubsRead({ view: "my_notes" }, accountId, check), { mark, read, value } = list, reread = () => void read();
  const sender = useClubsCommand(accountId, { shows: mark, reread, check }), { last, isFresh, done, drop } = useLastDone<{ words: string }>(check, mark), { isActed, act } = useActed(mark);
  const [pressed, setPressed] = useState<string | null>(null), line = useRef<HTMLParagraphElement>(null), mayGoOn = useMayGoOn();
  // The note goes, so the reader goes on at what they did.
  useEffect(() => { if (last && mayGoOn(line.current)) line.current?.focus(); }, [last, mayGoOn]);
  // About a note that has left the list.
  const gone = sender.problem && !value?.rows.some(({ noteId }) => noteId === pressed) ? sender.problem : null;
  return (
    <>
      <p ref={line} role="status" tabIndex={-1} className="mt-sm text-control font-medium empty:hidden focus-ring">{last && isFresh ? last.words : ""}</p>
      {gone ? <div className="mt-sm"><ClubsProblem problem={gone} /></div> : null}
      <Opened title="Your notes, latest first" of="your notes" none="You have no tasting notes." more="Show more of your notes" list={list} keyOf={({ noteId }) => noteId}>
        {(note) => (
          <OwnNote
            note={note} isOld={isActed(note.noteId)} onDone={() => { done({ words: "Your note is deleted." }); act(note.noteId); reread(); }}
            sender={{ ...sender, problem: pressed === note.noteId ? sender.problem : null, send: (command) => { setPressed(note.noteId); drop(); return sender.send(command); } }}
          />
        )}
      </Opened>
    </>
  );
}

function OwnNote({ note, sender, isOld, onDone }: { note: MyNote; /** Its problem is about this note. */ sender: ClubsSender; /** It was deleted, and the list hasn't been read since. */ isOld: boolean; onDone: () => void }) {
  const { noteId, title, time, wine } = note, href = wine && wineHref(wine), name = wine ? wineWords(wine) : "A wine that isn’t shown";
  return (
    <div className="grid justify-items-start gap-xs py-xs">
      {href ? <Link href={href} onClick={guarded(href)} className="inline-flex min-h-11 items-center font-medium wrap-anywhere focus-ring"><bdi>{name}</bdi></Link> : <p className="font-medium">{name}</p>}
      <p className="text-ink-soft wrap-anywhere">{title === null ? "A tasting that a moderator took down" : <bdi>{title}</bdi>} · {dayWords(time.startsLocal)}</p>
      <NoteBody note={note} />
      {sender.problem ? <ClubsProblem problem={sender.problem} /> : null}
      {isOld ? null : <AskFirst size="sm" sender={sender} command={{ kind: "delete_note", noteId }} press="Delete it" label={name} about="Delete your note? It can’t be brought back." yes="Delete it" no="Keep it" working="Deleting…" onDone={onDone} />}
    </div>
  );
}
