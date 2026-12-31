"use client";

import { useId, useRef, useState } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { AskFirst } from "../feed/ask-first";
import { OK_NOTICE } from "../people/form-parts";
import { signInTo } from "../people/people-api";
import { useFocusTrail } from "../people/use-focus-trail";
import { CARD } from "../setup/setup-api";
import type { WinePanelProps } from "../shell/wine-panels";
import { ListEnd } from "./list-end";
import { ReviewForm } from "./review-form";
import { OwnReviewBody, ReviewEntry } from "./review-row";
import { ratingWords } from "./reviews-words";
import styles from "./reviews.module.css";
import { Stars } from "./stars";
import { useReviews, useReviewsCommand } from "./use-reviews";

/** Back to this page after signing in. A plain link, because /login is a document-only entrance. */
export function SignInFor({ children }: { children: string }) {
  return <a href={signInTo(location.pathname + location.search)} className={SECONDARY_LINK}>{children}</a>;
}
/** The first of the rows that a press brought. */
export function goOnAtRow(list: HTMLElement | null, row: number) {
  list?.querySelectorAll<HTMLElement>(":scope > li")[row]?.focus({ preventScroll: true });
}

/** The rating, the reader's own review, and what others think. */
export function WineReviews({ wineId, editionId, accountId }: WinePanelProps) {
  const id = useId(), rows = useRef<HTMLUListElement>(null), trail = useFocusTrail();
  const list = useReviews({ view: "reviews", wineId, ...(editionId === null ? {} : { editionId }) }, accountId);
  const { body } = list;
  if (!list.isShown) return null;
  const others = body?.rows.filter(({ reviewId }) => reviewId !== body.mine?.reviewId) ?? [];
  return (
    <section aria-labelledby={id} tabIndex={-1} {...trail} className={`${CARD} grid justify-items-start gap-md outline-none`}>
      <h2 id={id} className="font-serif text-heading-sm font-bold">Reviews</h2>
      {body ? (
        <>
          <div className="flex flex-wrap items-center gap-sm">
            {body.rating.average !== null ? (
              <>
                <span aria-hidden="true" className={styles.average}>{body.rating.average.toFixed(1)}</span>
                <span className={styles.big}><Stars halfStars={body.rating.average * 2} /></span>
              </>
            ) : null}
            <p className="text-control text-ink-soft">{ratingWords(body.rating)}</p>
          </div>
        </>
      ) : list.task === "all" ? <p role="status" className="text-control text-ink-soft">Loading reviews…</p> : null}
      {accountId === null ? <SignInFor>Sign in to write a review</SignInFor>
        : <OwnReviewPart wineId={wineId} editionId={editionId} accountId={accountId} isRead={body !== null} own={body?.mine ?? null} onChanged={list.again} />}
      {others.length > 0 ? (
        <ul ref={rows} className="w-full">
          {others.map((review) => <li key={review.reviewId} tabIndex={-1} className="border-t border-rule py-md outline-none"><ReviewEntry review={review} withVintage={editionId === null} accountId={accountId} /></li>)}
        </ul>
      ) : null}
      <ListEnd list={list} hasMore={body !== null && body.next !== null} words="Show more reviews" onMore={() => goOnAtRow(rows.current, others.length)} />
    </section>
  );
}

function OwnReviewPart({ wineId, editionId, accountId, isRead, own, onChanged }: WinePanelProps & {
  accountId: string; /** False until it is known if there is one. */ isRead: boolean; own: Parameters<typeof OwnReviewBody>[0]["review"] | null; onChanged: () => Promise<unknown>;
}) {
  const sender = useReviewsCommand(accountId), status = useRef<HTMLDivElement>(null);
  /** What the open form is about, with the review it changes. */
  const [writing, setWriting] = useState<{ editionId: string | null; own: typeof own } | null>(null);
  const [told, setTold] = useState<{ editionId: string | null; words: string } | null>(null);

  async function saved(words: string) {
    // First what is stored now, so the words never stand beside the older review.
    await onChanged();
    setWriting(null);
    setTold({ editionId: writing ? writing.editionId : editionId, words });
    requestAnimationFrame(() => status.current?.focus({ preventScroll: true }));
  }
  const slot = `delete:${own?.reviewId}`;
  return (
    <div className="grid w-full justify-items-start gap-sm">
      <div ref={status} tabIndex={-1} role="status" className="outline-none empty:hidden">{told && told.editionId === editionId ? <p className={OK_NOTICE}>{told.words}</p> : null}</div>
      {writing ? (
        <ReviewForm wineId={wineId} editionId={writing.editionId} isElsewhere={writing.editionId !== editionId} own={writing.own} sender={sender} onClose={() => setWriting(null)}
          onSaved={() => void saved("Your review is saved.")} />
      ) : own ? (
        <article aria-label="Your review" className="grid w-full justify-items-start gap-xs rounded-card border border-rule bg-surface-raised p-md">
          <h3 className="text-control font-semibold">Your review</h3>
          <OwnReviewBody review={own} />
          <div className="flex w-full flex-wrap gap-xs">
            <PressButton size="sm" disabled={sender.busy} onClick={() => { setTold(null); setWriting({ editionId, own }); }}>Change</PressButton>
            <AskFirst name="Delete" label="Delete your review" ask="Its stars, its words and your earlier versions go, and that can't be undone." yes="Delete it" keep="Keep it" busy={sender.busy} sending={sender.sending === slot}
              onYes={async () => {
                const outcome = await sender.send(slot, { kind: "delete_review", reviewId: own.reviewId });
                if (outcome?.ok) await saved("Your review is deleted."); else if (outcome?.maybe) void onChanged();
                return outcome;
              }} />
          </div>
        </article>
      ) : !isRead ? null : <PressButton tone="primary" onClick={() => { setTold(null); setWriting({ editionId, own: null }); }}>Write a review</PressButton>}
    </div>
  );
}
