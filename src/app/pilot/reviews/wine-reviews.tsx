"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { AskFirst } from "../feed/ask-first";
import { OK_NOTICE } from "../people/form-parts";
import { signInTo } from "../people/people-api";
import { focusIsFree, useFocusTrail } from "../people/use-focus-trail";
import { CARD } from "../setup/setup-api";
import type { WinePanelProps } from "../shell/wine-panels";
import { ListEnd } from "./list-end";
import {
  countReviewFilters,
  indexReviews,
  matchReviewSearch,
  REVIEW_FILTER_MIN_ROWS,
  ReviewFilters,
  selectReviews,
  type ReviewSortOrder,
} from "./review-filters";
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
  const id = useId(), headingRef = useRef<HTMLHeadingElement>(null), rows = useRef<HTMLUListElement>(null);
  const searchRef = useRef<HTMLInputElement>(null), listEndRef = useRef<HTMLDivElement>(null), trail = useFocusTrail();
  const list = useReviews({ view: "reviews", wineId, ...(editionId === null ? {} : { editionId }) }, accountId);
  const { body } = list;

  const scopeKey = `${wineId}:${editionId ?? "all"}`;
  const [shownScope, setShownScope] = useState(scopeKey);
  const [query, setQuery] = useState("");
  const [onlyNotes, setOnlyNotes] = useState(false);
  const [order, setOrder] = useState<ReviewSortOrder>("recent");
  if (shownScope !== scopeKey) {
    setShownScope(scopeKey);
    setQuery("");
    setOnlyNotes(false);
    setOrder("recent");
  }

  const restoreFocus = useRef(false);
  const filterHadFocus = useRef(false);
  const beforeMore = useRef<ReadonlySet<string> | null>(null);

  const others = useMemo(
    () => body?.rows.filter(({ reviewId }) => reviewId !== body.mine?.reviewId) ?? [],
    [body],
  );
  const withVintage = editionId === null;
  const indexed = useMemo(() => indexReviews(others), [others]);
  const searchMatched = useMemo(() => matchReviewSearch(indexed, query), [indexed, query]);
  const counts = useMemo(() => countReviewFilters(searchMatched), [searchMatched]);
  const visibleReviews = useMemo(() => selectReviews(searchMatched, onlyNotes, order), [searchMatched, onlyNotes, order]);

  const hasFilters = query !== "" || onlyNotes;
  const hasActiveControls = hasFilters || order !== "recent";
  const showControls = list.isShown && body !== null && (others.length >= REVIEW_FILTER_MIN_ROWS || hasActiveControls);
  const showNotesToggle = onlyNotes || (indexed.some((item) => item.hasNotes) && indexed.some((item) => !item.hasNotes));
  const emptyFilteredMessage = others.length === 0
    ? "No other reviews are loaded right now."
    : body?.next
      ? "No loaded review matches these filters. Show more reviews to check older ones, or clear filters."
      : "No loaded review matches these filters.";
  const liveStatus = !hasActiveControls || body === null ? ""
    : visibleReviews.length === 0 ? emptyFilteredMessage
    : `Showing ${visibleReviews.length} of ${others.length} loaded ${others.length === 1 ? "review" : "reviews"}`;

  const wasShowingControls = useRef(showControls);
  useEffect(() => {
    const collapsed = wasShowingControls.current && !showControls;
    wasShowingControls.current = showControls;
    if (restoreFocus.current) {
      restoreFocus.current = false;
      filterHadFocus.current = false;
      (searchRef.current ?? headingRef.current)?.focus();
    } else if (collapsed) {
      const shouldRestore = filterHadFocus.current;
      filterHadFocus.current = false;
      if (shouldRestore && focusIsFree()) headingRef.current?.focus();
    }
  }, [showControls, hasActiveControls, query]);

  useEffect(() => {
    if (list.task === "more") {
      beforeMore.current ??= new Set(visibleReviews.map((review) => review.reviewId));
      return;
    }
    if (beforeMore.current === null) return;
    const before = beforeMore.current;
    beforeMore.current = null;
    if (list.problem !== null) return;
    const section = headingRef.current?.closest("section");
    const moreButton = listEndRef.current?.querySelector<HTMLButtonElement>("button");
    if (!focusIsFree() && document.activeElement !== moreButton && document.activeElement !== section) return;
    const firstNewIndex = visibleReviews.findIndex((review) => !before.has(review.reviewId));
    if (firstNewIndex >= 0) {
      if (order === "recent") goOnAtRow(rows.current, firstNewIndex);
      else rows.current?.querySelectorAll<HTMLElement>(":scope > li")[firstNewIndex]?.focus();
    } else if (hasFilters && body?.next) {
      moreButton?.focus({ preventScroll: true });
    } else {
      (rows.current ?? headingRef.current)?.focus({ preventScroll: true });
    }
  }, [list.task, list.problem, visibleReviews, hasFilters, order, body?.next]);

  if (!list.isShown) return null;

  function clearSearch() {
    restoreFocus.current = true;
    setQuery("");
  }

  function clearAll() {
    restoreFocus.current = true;
    setQuery("");
    setOnlyNotes(false);
    setOrder("recent");
  }

  return (
    <section aria-labelledby={id} tabIndex={-1} {...trail} className={`${CARD} grid justify-items-start gap-md outline-none`}>
      <h2 id={id} ref={headingRef} tabIndex={-1} className="font-serif text-heading-sm font-bold focus-ring">Reviews</h2>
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
      {showControls ? (
        <div
          className="w-full"
          onFocusCapture={() => { filterHadFocus.current = true; }}
          onBlurCapture={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) filterHadFocus.current = false;
          }}
        >
          <ReviewFilters
            searchRef={searchRef}
            query={query}
            onQuery={setQuery}
            onClearQuery={clearSearch}
            onlyNotes={onlyNotes}
            onOnlyNotes={setOnlyNotes}
            showNotesToggle={showNotesToggle}
            counts={counts}
            order={order}
            onOrder={setOrder}
            hasActiveControls={hasActiveControls}
            hasMatches={visibleReviews.length > 0}
            withVintage={withVintage}
            onClearAll={clearAll}
          />
        </div>
      ) : null}
      {/* Kept mounted outside conditional controls so screen readers announce the first filter and zero-result transitions. */}
      <p aria-live="polite" aria-atomic="true" className={liveStatus && visibleReviews.length > 0 ? "text-body-sm text-ink-soft" : "sr-only"}>
        {liveStatus}
      </p>
      {visibleReviews.length > 0 ? (
        <ul ref={rows} tabIndex={-1} className="w-full outline-none">
          {visibleReviews.map((review) => <li key={review.reviewId} tabIndex={-1} className="border-t border-rule py-md outline-none"><ReviewEntry review={review} withVintage={withVintage} accountId={accountId} /></li>)}
        </ul>
      ) : body !== null && hasActiveControls ? (
        <div className="flex w-full flex-wrap items-center justify-between gap-sm rounded-card border border-rule bg-surface-raised p-md">
          <p className="text-control text-ink-soft">{emptyFilteredMessage}</p>
          <PressButton size="sm" onClick={clearAll}>Clear filters</PressButton>
        </div>
      ) : null}
      <div ref={listEndRef}>
        <ListEnd list={list} hasMore={body !== null && body.next !== null} words="Show more reviews" onMore={() => undefined} />
      </div>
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
