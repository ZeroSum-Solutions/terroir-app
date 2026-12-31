"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { Audience } from "@/domains/pilot/people/port";
import { REVIEW_TEXT_MAX, reviewsCommandSchema, type OwnReview } from "@/domains/pilot/reviews/port";
import { WritingField } from "../feed/writing-field";
import { useLeaveGuardWithWords } from "../setup/setup-api";
import { ReadersField } from "./readers-field";
import { RefusedWithWay } from "./refused";
import { ELSEWHERE, tidy, UNSTORABLE } from "./reviews-words";
import { StarField } from "./stars";
import type { Outcome, ReviewsSender } from "./use-reviews";

type Problems = { stars?: string; text?: string; audience?: string };

/** Writes a review or changes the one there is. `editionId` is what it is about, also after the page turned to another vintage. */
export function ReviewForm({ wineId, editionId, isElsewhere, own, sender, onSaved, onClose }: {
  wineId: string; editionId: string | null; isElsewhere: boolean; own: OwnReview | null; sender: ReviewsSender; onSaved: () => void; onClose: () => void;
}) {
  const id = useId(), slot = `review:${wineId}:${editionId}`;
  const [halfStars, setHalfStars] = useState<number | null>(own?.halfStars ?? null);
  const [text, setText] = useState(own?.text ?? "");
  const [audience, setAudience] = useState<Audience | null>(own?.audience ?? null);
  const [problems, setProblems] = useState<Problems>({});
  const [refused, setRefused] = useState<Extract<Outcome, { ok: false }> | null>(null);
  const stars = useRef<HTMLInputElement>(null), words = useRef<HTMLTextAreaElement>(null), first = useRef<HTMLInputElement>(null), end = useRef<HTMLDivElement>(null);
  const isSending = sender.sending === slot;
  const isChanged = halfStars !== (own?.halfStars ?? null) || text !== (own?.text ?? "") || audience !== (own?.audience ?? null);
  const held = useLeaveGuardWithWords(isChanged || isSending, isSending ? "Your review is still being sent. Wait for the answer, then leave." : "Your review isn't saved yet. Save it, or press Not now, then leave.");
  useEffect(() => { stars.current?.focus({ preventScroll: true }); }, []);
  // The button that was pressed lost the focus while it was sending.
  useEffect(() => { if (refused) end.current?.focus(); }, [refused]);
  const typed = (change: () => void) => { change(); setProblems({}); setRefused(null); };

  async function save(event: FormEvent) {
    event.preventDefault();
    if (sender.busy) return;
    const said = tidy(text);
    const found: Problems = {
      ...(halfStars === null && { stars: "Choose how many stars first." }), ...(audience === null && { audience: "Choose who can read it." }),
    };
    const command = reviewsCommandSchema.safeParse({ kind: "write_review", wineId, editionId, halfStars, text: said === "" ? null : said, audience });
    if (!command.success && Object.keys(found).length === 0) found.text = UNSTORABLE;
    setProblems(found);
    if (!command.success) { (found.stars ? stars : found.audience ? first : words).current?.focus(); return; }
    setRefused(null);
    const outcome = await sender.send(slot, command.data);
    if (outcome?.ok) onSaved(); else if (outcome) setRefused(outcome);
  }
  return (
    <form onSubmit={(event) => void save(event)} noValidate aria-label={own ? "Change your review" : "Write a review"} aria-busy={isSending || undefined} className="grid w-full gap-md rounded-card border border-rule bg-surface-raised p-md">
      <p className="text-control text-ink-soft">{isElsewhere ? ELSEWHERE : editionId === null ? "This is about the wine as a whole. To review one vintage, choose it at the top of the page." : "This is about the vintage that the page shows."}</p>
      <StarField id={`${id}-stars`} value={halfStars} disabled={sender.busy} problem={problems.stars ?? null} fieldRef={stars} onChange={(value) => typed(() => setHalfStars(value))} />
      <WritingField id={`${id}-text`} label="What did you think? (optional)" value={text} most={REVIEW_TEXT_MAX} rows={4} problem={problems.text ?? null} readOnly={sender.busy} fieldRef={words} onChange={(value) => typed(() => setText(value))} />
      <ReadersField id={id} value={audience} disabled={sender.busy} problem={problems.audience ?? null} firstRef={first} onChange={(level) => typed(() => setAudience(level))} />
      <p className="text-control text-ink-soft">Only a review for everyone or for members counts in the rating.{own ? " Your earlier version stays readable for you alone." : ""}</p>
      {held}
      <div ref={end} tabIndex={-1} className="grid justify-items-start gap-sm outline-none">
        {refused ? <RefusedWithWay refused={refused} /> : null}
        <div className="flex flex-wrap gap-xs">
          <PressButton type="submit" tone="primary" busy={isSending} disabled={sender.busy}>{isSending ? "Saving…" : own ? "Save changes" : "Save review"}</PressButton>
          <PressButton disabled={sender.busy} onClick={onClose}>Not now</PressButton>
        </div>
      </div>
    </form>
  );
}
