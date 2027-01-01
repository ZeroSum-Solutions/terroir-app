"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { eventsCommandSchema, NOTE_MAX, type EventsCommand } from "@/domains/pilot/clubs/port";

import { WritingField } from "../../feed/writing-field";
import { StarField } from "../../reviews/stars";
import type { Refused } from "../clubs-api";
import { ClubsProblem } from "../clubs-reader";
import { HIDDEN_CHARACTER } from "../form-fields";
import { tidyNote, type NoteDraft } from "./note-drafts";

export type SaveNote = Extract<EventsCommand, { kind: "save_note" }>;

/** Writes what somebody thinks of one wine at a tasting, or changes it. Words, stars or both. */
export function NoteForm({ eventId, pourId, about, isShown, draft, warning, isPressed, busy, problem: refused, onDraft, onSave, onClose }: {
  eventId: string; pourId: string; /** Which wine, for a screen reader. */ about: string; /** Everybody can read which wine it is. */ isShown: boolean; draft: NoteDraft;
  /** Their note is another one by now than when this began. `count`: how often a press was stopped because of it, each of which is told again. */ warning: { words: string; count: number } | null; /** A press opened it just now, so the reader goes on in it. */ isPressed: boolean;
  busy: boolean; problem: Refused | null; onDraft: (draft: NoteDraft) => void; onSave: (command: SaveNote) => void; onClose: () => void;
}) {
  const id = useId(), [problem, setProblem] = useState<string | null>(null), { words, halfStars, of } = draft;
  const first = useRef<HTMLInputElement>(null), field = useRef<HTMLTextAreaElement>(null), wasPressed = useRef(isPressed);
  useEffect(() => { if (wasPressed.current) first.current?.focus({ preventScroll: true }); }, []);
  const type = (change: Partial<NoteDraft>) => { setProblem(null); onDraft({ ...draft, ...change }); };

  function save(event: FormEvent) {
    event.preventDefault();
    const text = tidyNote(words), isEmpty = text === "" && halfStars === null;
    const { success, data: command } = eventsCommandSchema.safeParse({ kind: "save_note", eventId, pourId, words: text === "" ? null : text, halfStars });
    setProblem(isEmpty ? "Write something, or choose how many stars." : success ? null : HIDDEN_CHARACTER);
    if (!success || command.kind !== "save_note") return field.current?.focus();
    onSave(command);
  }

  return (
    <form onSubmit={save} noValidate aria-label={of ? `Change your note about ${about}` : `Write a note about ${about}`} className="grid gap-md rounded-card border border-rule p-md">
      <p className="text-control text-ink-soft">{isShown ? "Organisers and everyone who has a seat can read it." : "Only you can read it until an organiser shows this wine. Then organisers and everyone who has a seat can."}</p>
      <div className="grid justify-items-start gap-xs">
        <StarField id={`${id}-stars`} value={halfStars} disabled={busy} problem={null} fieldRef={first} onChange={(stars) => type({ halfStars: stars })} />
        {halfStars === null ? null : <PressButton size="sm" disabled={busy} onClick={() => { type({ halfStars: null }); first.current?.focus(); }}>No stars</PressButton>}
      </div>
      <WritingField id={`${id}-words`} label="What do you think?" value={words} most={NOTE_MAX} rows={4} problem={problem} readOnly={busy} fieldRef={field} onChange={(text) => type({ words: text })} />
      {warning ? <ClubsProblem key={warning.count} problem={{ code: "refused", words: warning.words }} /> : null}
      {refused ? <ClubsProblem problem={refused} /> : null}
      <div className="flex flex-wrap gap-xs">
        <PressButton type="submit" tone="primary" busy={busy} disabled={busy}>{busy ? "Saving…" : "Save the note"}</PressButton>
        <PressButton disabled={busy} onClick={onClose}>Not now</PressButton>
      </div>
    </form>
  );
}
