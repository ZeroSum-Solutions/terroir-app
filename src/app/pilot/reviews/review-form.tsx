"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { AUDIENCES } from "@/domains/pilot/people/port";
import { REVIEW_NOTE_MAX } from "@/domains/pilot/reviews/port";
import type { NamedWine } from "@/domains/pilot/wines/port";

import { useLeaveGuardWithWords } from "../setup/setup-api";
import { baseOf, draftOf, dropDraft, isSameDraft, keepDraft, type Draft, type ShownReview } from "./review-drafts";
import { Note, Problem, RISK_NOTICE, sightWords, Stars } from "./review-parts";
import { aboutWords, AUDIENCE_WORDS, STAR_CHOICES } from "./review-words";
import { readReviews, tidyNote } from "./reviews-api";
import { useReviewCommand } from "./use-review-command";

/**
 * Writes the review of one vintage, or changes it. It stays with the vintage it was opened on, whatever the page shows by
 * now, and says which one that is. After it was changed on another device, it shows what is saved now beside the words typed here.
 */
export function ReviewForm({ wine, saved: opened, draft, moved: openedLate, accountId, onSaved, onClose }: {
  wine: NamedWine; saved: ShownReview | null; draft: Draft; /** The saved review changed after the draft was typed. */ moved: boolean;
  accountId: string; onSaved: () => void; onClose: () => void;
}) {
  const id = useId();
  const [saved, setSaved] = useState(opened);
  const [moved, setMoved] = useState(openedLate);
  const [{ halfStars, note, audience }, setDraft] = useState(draft);
  const [missing, setMissing] = useState<{ field: "stars" | "audience"; tries: number } | null>(null);
  const { send, busy, problem, clear } = useReviewCommand(accountId);
  const heading = useRef<HTMLHeadingElement>(null);
  const stars = useRef<HTMLInputElement>(null), audiences = useRef<HTMLInputElement>(null);
  const typed: Draft = { halfStars, note, audience };
  const held = useLeaveGuardWithWords(busy || !isSameDraft(typed, draftOf(saved)), busy ? "Your review is still being sent. Wait for the answer." : "Your review isn’t saved yet. Save it, or close it. This tab keeps it until you sign out.");
  function change(part: Partial<Draft>) {
    const next = { ...typed, ...part };
    setDraft(next);
    keepDraft(accountId, wine, next, saved);
    setMissing(null);
  }

  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => { if (missing) (missing.field === "stars" ? stars : audiences).current?.focus(); }, [missing]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (halfStars === null || audience === null) return setMissing({ field: halfStars === null ? "stars" : "audience", tries: (missing?.tries ?? 0) + 1 });
    const { wineId, editionId } = wine;
    const answer = await send({
      kind: "save", wineId, editionId, base: baseOf(saved), halfStars, note: tidyNote(note), audience,
    });
    if (answer && "done" in answer) {
      dropDraft(accountId, wine);
      return onSaved();
    }
    if (answer?.code === "REVIEW_STALE") await catchUp();
  }

  /** Brings what is saved now, so that the next save replaces that and not something unseen. */
  async function catchUp() {
    const { wineId, editionId } = wine;
    const now = await readReviews({ view: "wine", wine: wineId, ...(editionId === null ? {} : { edition: editionId }) }, accountId, new AbortController().signal);
    // Closed meanwhile. Another form may be open by now, and it isn't this one's to close.
    if (heading.current === null) return;
    // Nobody's answer: the sign-in ended in between, and it says nothing about the review.
    if (!now.ok || now.value.accountId === null) return;
    // It can’t be changed any more. The page says so.
    if (now.value.mine?.state === "hidden") return onClose();
    setSaved(now.value.mine);
    setMoved(true);
  }

  return (
    <form noValidate onSubmit={submit} aria-labelledby={`${id}-title`} className="grid gap-md">
      <h3 id={`${id}-title`} ref={heading} tabIndex={-1} className="font-serif text-subheading focus-ring">Your review {aboutWords(wine)}</h3>
      {wine.vintage === null ? <p className="text-control text-ink-soft">To review one vintage, close this and choose the vintage first.</p> : null}
      <fieldset disabled={busy} className="min-w-0" aria-describedby={missing?.field === "stars" ? `${id}-stars` : undefined}>
        <legend className="text-control font-medium">Your stars, from 1 to 5</legend>
        {missing?.field === "stars" ? <p key={missing.tries} id={`${id}-stars`} role="alert" className={`mt-xs ${RISK_NOTICE}`}>Choose your stars first.</p> : null}
        <div className="mt-xs flex flex-wrap gap-xs">
          {STAR_CHOICES.map((choice, index) => (
            <label key={choice} className="relative flex size-12 cursor-pointer items-center justify-center rounded-pill border border-edge text-control font-medium tabular-nums has-checked:border-mark has-checked:bg-surface-inverse has-checked:text-on-inverse has-disabled:cursor-not-allowed has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus">
              <input ref={index === 0 ? stars : undefined} type="radio" name={`${id}-stars`} className="absolute inset-0 size-full cursor-[inherit] appearance-none rounded-pill outline-none" checked={halfStars === choice} onChange={() => change({ halfStars: choice })} />
              {choice / 2}<span className="sr-only"> {choice === 2 ? "star" : "stars"}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div>
        <label htmlFor={`${id}-note`} className="text-control font-medium">Your note (optional)</label>
        <textarea
          id={`${id}-note`} value={note} rows={4} maxLength={REVIEW_NOTE_MAX} disabled={busy} onChange={(event) => change({ note: event.target.value })}
          className="mt-xs block w-full rounded-[14px] border border-edge bg-surface px-sm py-xs text-base text-ink focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled"
        />
        {note.length > REVIEW_NOTE_MAX - 200 ? <p className="mt-xs text-control text-ink-soft">{note.length} of {REVIEW_NOTE_MAX} characters</p> : null}
      </div>
      <fieldset disabled={busy} className="min-w-0" aria-describedby={missing?.field === "audience" ? `${id}-audience` : undefined}>
        <legend className="text-control font-medium">Who can see it?</legend>
        {missing?.field === "audience" ? <p key={missing.tries} id={`${id}-audience`} role="alert" className={`mt-xs ${RISK_NOTICE}`}>Choose who can see it first.</p> : null}
        {AUDIENCES.map((choice, index) => (
          <label key={choice} className="flex min-h-11 items-start gap-sm border-b border-rule py-sm text-control last:border-b-0">
            <input ref={index === 0 ? audiences : undefined} type="radio" name={`${id}-audience`} className="mt-0.5 size-5 shrink-0 accent-mark focus-ring" checked={audience === choice} onChange={() => change({ audience: choice })} />
            <span className="min-w-0">{AUDIENCE_WORDS[choice].name}<span className="block text-ink-soft">{AUDIENCE_WORDS[choice].about}</span></span>
          </label>
        ))}
      </fieldset>
      <p className="text-control text-ink-soft">If you work with this wine’s producer, now or later, your review gets a label that says so and doesn’t count in the average.</p>
      {moved ? (
        <div role="status" className="rounded-md border border-rule-strong p-sm text-control">
          <p className="font-medium">{saved ? "This is saved now:" : "Your earlier review was deleted."}</p>
          {saved ? <><Stars halfStars={saved.halfStars} />{saved.note === null ? null : <Note>{saved.note}</Note>}<p className="mt-xs text-ink-soft">{sightWords(saved)}</p></> : null}
          <p className="mt-xs">{saved ? "Save to replace it with what you typed above, or keep it." : "Save to write a new one."}</p>
          {saved ? <PressButton className="mt-sm" disabled={busy} onClick={() => { dropDraft(accountId, wine); setDraft(draftOf(saved)); setMoved(false); clear(); heading.current?.focus(); }}>Keep the saved one</PressButton> : null}
        </div>
      ) : null}
      {problem ? <Problem problem={problem} /> : null}
      {held}
      <div className="flex flex-wrap gap-sm">
        <PressButton type="submit" tone="primary" busy={busy}>{busy ? "Saving…" : "Save review"}</PressButton>
        <PressButton disabled={busy} onClick={onClose}>Close</PressButton>
      </div>
    </form>
  );
}
