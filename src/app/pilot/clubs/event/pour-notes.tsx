"use client";

import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { Pour } from "@/domains/pilot/clubs/port";

import { ReportButton } from "../../safety/report-button";
import { Moved } from "../../safety/settled-press";
import { AskFirst } from "../ask-first";
import { ClubList } from "../club-list";
import { PersonName } from "../club/person-name";
import { ClubsProblem } from "../clubs-reader";
import { useMayGoOn } from "../last-press";
import { useClubsCommand } from "../use-clubs-command";
import { useClubsRead } from "../use-clubs-read";
import { useLastDone } from "../use-last-done";
import { NoteBody } from "./note-body";

type Props = { eventId: string; pour: Pour; /** Its number on the list. */ number: number; accountId: string; check: unknown };

/** What people wrote about one wine of a tasting, behind a press: a list may have forty wines. For a row that wraps. */
export function PourNotes(props: Props) {
  const [isOpen, setIsOpen] = useState(false), [wasOpen, setWasOpen] = useState(false), about = `about wine ${props.number}`;
  return (
    <>
      <PressButton size="sm" aria-expanded={isOpen} aria-label={isOpen ? `Close the notes ${about}` : `Notes ${about}`} onClick={() => { setIsOpen(!isOpen); setWasOpen(true); }}>{isOpen ? "Close the notes" : "Notes"}</PressButton>
      {wasOpen ? <div hidden={!isOpen} className="basis-full"><Notes {...props} /></div> : null}
    </>
  );
}

function Notes({ eventId, pour: { pourId, shownAt }, number, accountId, check }: Props) {
  const notes = useClubsRead({ view: "notes", eventId, pourId }, accountId, check), { value, mark, problem, busy, read } = notes, reread = () => void read(), about = `wine ${number}`;
  const sender = useClubsCommand(accountId, { shows: mark, reread, check }), { last, isFresh, isOld, done, drop } = useLastDone<{ words: string }>(check, mark);
  const line = useRef<HTMLParagraphElement>(null), moved = useContext(Moved), mayGoOn = useMayGoOn();
  const said = last && isFresh ? last.words : "", drawn = JSON.stringify([value, said, problem?.words, sender.problem?.words]);
  useLayoutEffect(() => { moved(); }, [moved, drawn]);
  // The question goes, so the reader goes on at what it did.
  useEffect(() => { if (last && mayGoOn(line.current)) line.current?.focus(); }, [last, mayGoOn]);
  const send = { ...sender, send: ((command) => { drop(); return sender.send(command); }) as typeof sender.send };
  return (
    <div className="grid gap-sm">
      <p ref={line} role="status" tabIndex={-1} className="text-control font-medium empty:hidden focus-ring">{said || (value === null && busy ? "Loading…" : "")}</p>
      {problem && !problem.ofMore ? <ClubsProblem problem={problem} of={`notes about ${about}`} onRetry={reread} /> : null}
      {sender.problem && !value?.rows.some(({ mine }) => mine) ? <ClubsProblem problem={sender.problem} /> : null}
      {value?.rows.length === 0 && !isOld ? <p className="text-control text-ink-soft">{shownAt !== null ? "There are no notes yet." : "Notes show once this wine is shown."}</p> : null}
      <ClubList list={notes} keyOf={({ noteId }) => noteId} more="Show more notes">
        {(note) => (
          <div className="grid justify-items-start gap-xs py-xs">
            {note.mine ? <p className="font-medium">Your note</p> : <PersonName person={note.person} />}
            <NoteBody note={note} />
            {note.mine && sender.problem ? <ClubsProblem problem={sender.problem} /> : null}
            {!note.mine ? <ReportButton item={{ kind: "event_note", id: note.noteId }} accountId={accountId} /> : isOld ? null : (
              <AskFirst size="sm" sender={send} command={{ kind: "delete_note", noteId: note.noteId }} press="Delete it" label={about} about="Delete your note? It can’t be brought back." yes="Delete it" no="Keep it" working="Deleting…" onDone={() => { done({ words: "Your note is deleted." }); reread(); }} />
            )}
          </div>
        )}
      </ClubList>
    </div>
  );
}
