"use client";

import { useContext, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { EventsRead, Pour } from "@/domains/pilot/clubs/port";

import { ReportButton } from "../../safety/report-button";
import { Moved } from "../../safety/settled-press";
import { useLeaveGuardWithWords } from "../../setup/setup-api";
import { AskFirst } from "../ask-first";
import { readClubs, type Refused, type Sent } from "../clubs-api";
import { ClubList } from "../club-list";
import { PersonName } from "../club/person-name";
import { ClubsProblem } from "../clubs-reader";
import { useMayGoOn } from "../last-press";
import { useClubsCommand } from "../use-clubs-command";
import { useClubsRead } from "../use-clubs-read";
import { useLastDone } from "../use-last-done";
import { matchesPourNoteFilter, pourNotesFilterConfig } from "./event-list-filters";
import { NoteBody } from "./note-body";
import { isKnown, isSameNote, isUnsaved, type NoteDraft } from "./note-drafts";
import { NoteForm, type SaveNote } from "./note-form";

type Props = {
  eventId: string; pour: Pour; /** Its number on the list. */ number: number; accountId: string; check: unknown; /** False once the tasting is cancelled. */ mayWrite: boolean;
  /** What is being written about this wine, null while nothing is. */ draft: NoteDraft | null; onDraft: (draft: NoteDraft | null) => void;
};
type Note = EventsRead<"notes">["rows"][number];
const ownIn = (notes: EventsRead<"notes"> | null) => notes?.rows.find(({ mine }) => mine) ?? null;

/** The reader's own note as it is stored now, or why nobody can tell. Apart from the list, which something else may read again meanwhile. */
async function newestOwn(eventId: string, pourId: string, accountId: string): Promise<{ note: Note | null } | Refused> {
  for (let after: string | null = null; ;) {
    const sent: Sent<EventsRead<"notes">> = await readClubs({ view: "notes", eventId, pourId, ...(after === null ? {} : { after }) }, accountId, new AbortController().signal);
    if (!sent.ok) return sent.code === "unknown" ? UNCHECKED : sent;
    const note = ownIn(sent.value);
    if (note || sent.value.next === null) return { note };
    after = sent.value.next;
  }
}
const UNCHECKED: Refused = { ok: false, code: "unknown", words: "We couldn’t check if your note changed on another device, so this one isn’t saved yet. Check the connection, then save it again." };
/** One like it was sent before. */
const STILL_UNKNOWN: Refused = { ...UNCHECKED, words: "We still can’t tell if your note was saved. Check the connection, then save it again." };
const SAVED = "Your note is saved.";

/** What people wrote about one wine of a tasting, behind a press: a list may have forty wines. For a row that wraps. */
export function PourNotes(props: Props) {
  const { number, mayWrite, draft } = props, writes = mayWrite && draft !== null, [isOpen, setIsOpen] = useState(writes), [wasOpen, setWasOpen] = useState(writes), about = `about wine ${number}`, [isSaving, setIsSaving] = useState(false);
  // Beside the button, because the form may be closed over words that aren't saved.
  const held = useLeaveGuardWithWords(writes && (isSaving || isUnsaved(draft)), isSaving ? `Your note about wine ${number} is still being sent. Wait for the answer, then leave.` : `Your note about wine ${number} isn’t saved yet. ${isOpen ? "Save" : "Open the notes and save"} it, or press Not now, then leave.`);
  return (
    <>
      <PressButton size="sm" aria-expanded={isOpen} aria-label={isOpen ? `Close the notes ${about}` : `Notes ${about}`} onClick={() => { setIsOpen(!isOpen); setWasOpen(true); }}>{isOpen ? "Close the notes" : "Notes"}</PressButton>
      {held ? <div className="basis-full">{held}</div> : null}
      {/* What is being typed stays while this is closed. */}
      {wasOpen ? <div hidden={!isOpen} className="basis-full"><Notes {...props} isSaving={isSaving} onSaving={setIsSaving} /></div> : null}
    </>
  );
}

function Notes({ eventId, pour: { pourId, shownAt }, number, accountId, check, mayWrite, draft, onDraft, isSaving, onSaving }: Props & { isSaving: boolean; onSaving: (isSaving: boolean) => void }) {
  const notes = useClubsRead({ view: "notes", eventId, pourId }, accountId, check), { value, mark, problem, busy, read } = notes, reread = () => void read(), about = `wine ${number}`;
  const sender = useClubsCommand(accountId, { shows: mark, reread, check }), { last, isFresh, isOld, done, drop } = useLastDone<{ words: string; /** Nobody pressed anything just now. */ isQuiet?: boolean }>(check, mark);
  const [unchecked, setUnchecked] = useState<{ why: Refused; draft: NoteDraft } | null>(null), [stopped, setStopped] = useState<{ by: Note; count: number } | null>(null), [isPressed, setIsPressed] = useState(false), line = useRef<HTMLParagraphElement>(null), moved = useContext(Moved), mayGoOn = useMayGoOn();
  const [query, setQuery] = useState(""), [category, setCategory] = useState("all"), [filterFocused, setFilterFocused] = useState(false);
  const filter = useMemo(
    () => pourNotesFilterConfig(number, query, setQuery, category, setCategory, setFilterFocused),
    [number, query, category],
  );
  const hasFilter = query !== "" || category !== "all";
  const own = ownIn(value), ownHidden = own !== null && !matchesPourNoteFilter(own, query, category), form = mayWrite ? draft : null, said = last && isFresh ? last.words : "", isShown = shownAt !== null, { forget } = sender;
  // Somebody may write at two places. What came in between shows before it is replaced.
  const other = form && own && !isKnown(own, form) ? own : null, unseen = form && !other && stopped && !isKnown(stopped.by, form) ? stopped.by : null;
  const warning = other || unseen ? { count: stopped?.count ?? 0, words: `Your note changed on another page or device since you began this.${other && !ownHidden ? " It stands above as it is now." : ""} If you save, this one takes its place.` } : null;
  // Why it couldn't be checked is about what stood in the form then.
  const refused = unchecked !== null && unchecked.draft === form ? unchecked.why : sender.problem, isTwice = form !== null && problem !== null && problem.code !== "unknown" && problem.code === refused?.code;
  const drawn = JSON.stringify([value, said, form === null, warning, problem?.words, refused?.words]);
  useLayoutEffect(() => { moved(); }, [moved, drawn]);
  // The form or the question goes, so the reader goes on at what it did.
  useEffect(() => { if (last && !last.isQuiet && mayGoOn(line.current)) line.current?.focus(); }, [last, mayGoOn]);
  const send = { ...sender, send: ((command) => { drop(); return sender.send(command); }) as typeof sender.send };
  // "Not now" takes the form away, so the reader goes on at the button that opens one.
  const root = useRef<HTMLDivElement>(null), isBack = useRef(false);
  useEffect(() => {
    if (isBack.current && !form) {
      const visibleWrite = [...(root.current?.querySelectorAll<HTMLElement>("[data-write]") ?? [])].find((el) => el.closest("[hidden]") === null);
      const fallback = visibleWrite
        ?? root.current?.querySelector<HTMLElement>('input[type="search"], select')
        ?? root.current?.closest("li")?.querySelector<HTMLElement>("[aria-expanded]");
      fallback?.focus();
    }
    isBack.current = false;
  }, [form]);
  const finish = (words: string, isQuiet?: boolean) => { onDraft(null); done({ words, isQuiet }); reread(); };
  // It had no clear answer, or its page went before that, and the list says that it was saved.
  const settle = useEffectEvent(() => {
    // Also once nothing can be written here any more.
    if (!draft || !own || isSaving || !isSameNote(own, draft) || (sender.problem === null && !isUnsaved(draft))) return;
    forget("all");
    finish(SAVED, sender.problem === null);
  });
  // Only after a read: while somebody types, their words may be the same as the note for a moment.
  useEffect(() => { settle(); }, [value, isSaving]);
  // The reader's own note may be further down. Without it in sight they would write over it, so the rest is read first.
  const isReady = value !== null && !isOld, isPartly = mayWrite && own === null && value !== null && value.next !== null;
  useEffect(() => { if (isPartly && !problem) void read("more"); }, [isPartly, value, problem, read]);
  const write = (of: NoteDraft["of"]) => { forget(); drop(); setStopped(null); setIsPressed(true); onDraft({ words: of?.words ?? "", halfStars: of?.halfStars ?? null, of, sent: [] }); };

  async function save(command: SaveNote) {
    if (!form) return;
    onSaving(true);
    setUnchecked(null);
    const now = await newestOwn(eventId, pourId, accountId), told = other ?? unseen;
    if (!("note" in now)) {
      setUnchecked({ why: now === UNCHECKED && form.sent.length > 0 ? STILL_UNKNOWN : now, draft: form });
      // The list may not be theirs to read any more.
      if (now.code !== "unknown") reread();
    } else if (now.note && !isKnown(now.note, form) && !(told && isSameNote(now.note, told))) {
      setStopped({ by: now.note, count: (stopped?.count ?? 0) + 1 });
      reread();
    } else {
      onDraft({ ...form, sent: [...form.sent, { words: command.words, halfStars: command.halfStars }] });
      const sent = await send.send(command);
      if (sent?.ok) finish(SAVED);
      // A clear no: nothing came of this one.
      else if (sent && !sent.unclear) onDraft(form);
    }
    onSaving(false);
  }

  return (
    <div ref={root} className="grid gap-sm">
      <p ref={line} role="status" tabIndex={-1} className="text-control font-medium empty:hidden focus-ring">{said || (value === null && busy ? "Loading…" : "")}</p>
      {problem && !problem.ofMore && !isTwice ? <ClubsProblem problem={problem} of={`notes about ${about}`} onRetry={reread} /> : null}
      {sender.problem && !form && (own === null || ownHidden) ? <ClubsProblem problem={sender.problem} pressed={!filterFocused} /> : null}
      {isReady && value.rows.length === 0 && !form && !hasFilter ? <p className="text-control text-ink-soft">{isShown ? "There are no notes to read yet." : mayWrite ? "You can write a note now. Others read it once this wine is shown." : "Notes show once this wine is shown."}</p> : null}
      <ClubList list={notes} keyOf={({ noteId }) => noteId} more="Show more notes" filter={filter}>
        {(note) => (
          <div className="grid justify-items-start gap-xs py-xs">
            {note.mine ? <p className="font-medium">Your note</p> : <PersonName person={note.person} />}
            <NoteBody note={note} />
            {note.mine && sender.problem && !form ? <ClubsProblem problem={sender.problem} /> : null}
            {!note.mine ? <ReportButton item={{ kind: "event_note", id: note.noteId }} accountId={accountId} /> : isOld || form ? null : (
              <div className="flex flex-wrap gap-xs">
                {mayWrite ? <PressButton size="sm" data-write aria-label={`Change it: ${about}`} disabled={sender.busy !== null} onClick={() => write({ words: note.words, halfStars: note.halfStars })}>Change it</PressButton> : null}
                <AskFirst size="sm" sender={send} command={{ kind: "delete_note", noteId: note.noteId }} press="Delete it" label={about} about="Delete your note? It can’t be brought back." yes="Delete it" no="Keep it" working="Deleting…" onDone={() => finish("Your note is deleted.")} />
              </div>
            )}
          </div>
        )}
      </ClubList>
      {form ? (
        <NoteForm
          eventId={eventId} pourId={pourId} about={about} isShown={isShown} draft={form} warning={warning} isPressed={isPressed} busy={sender.busy !== null || isSaving} problem={refused}
          onDraft={(next) => { forget(); onDraft(next); }} onSave={(command) => void save(command)} onClose={() => { isBack.current = true; forget("all"); onDraft(null); }}
        />
      ) : mayWrite && isReady && own === null && !isPartly ? <div><PressButton size="sm" data-write aria-label={`Write a note: ${about}`} onClick={() => write(null)}>Write a note</PressButton></div> : null}
    </div>
  );
}
