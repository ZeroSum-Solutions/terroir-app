"use client";

import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";

import { PressButton } from "@/components/terroir-ui/press-button";
import { wineWords } from "@/domains/pilot/wines/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { guarded } from "@/lib/pilot/guarded-link";

import { useFocusTrail } from "../people/use-focus-trail";
import { Moved } from "../safety/settled-press";
import { CARD } from "../setup/setup-api";
import { AskFirst } from "./ask-first";
import { ClubsProblem } from "./clubs-reader";
import { NoteBody } from "./event/note-body";
import { dayWords, wineHref } from "./events-words";
import { useMayGoOn } from "./last-press";
import {
  countMyNotesRatings,
  indexMyNotes,
  matchMyNotesSearch,
  MyNotesFilters,
  NOTES_FILTER_MIN_ROWS,
  selectMyNotes,
  type MyNoteRow,
  type NotesRatingFilter,
  type NotesSortOrder,
} from "./my-notes-filters";
import { useClubsCommand, type ClubsSender } from "./use-clubs-command";
import { useClubsRead } from "./use-clubs-read";
import { useActed, useLastDone } from "./use-last-done";

type Who = { accountId: string; check: number };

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
  const list = useClubsRead({ view: "my_notes" }, accountId, check);
  const { mark, read, value, problem, busy } = list, reread = () => void read();
  const sender = useClubsCommand(accountId, { shows: mark, reread, check });
  const { last, isFresh, done, drop } = useLastDone<{ words: string }>(check, mark);
  const { isActed, act } = useActed(mark);
  const [pressed, setPressed] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [ratingFilter, setRatingFilter] = useState<NotesRatingFilter>("all");
  const [order, setOrder] = useState<NotesSortOrder>("latest");
  const [suppressMoreFocus, setSuppressMoreFocus] = useState(false);
  const [suppressGoneFocus, setSuppressGoneFocus] = useState(false);

  const line = useRef<HTMLParagraphElement>(null);
  const top = useRef<HTMLHeadingElement>(null);
  const listEl = useRef<HTMLUListElement>(null);
  const moreBtn = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const ratingRef = useRef<HTMLSelectElement>(null);
  const sortRef = useRef<HTMLSelectElement>(null);
  const moved = useContext(Moved);
  const mayGoOn = useMayGoOn();

  const loadedRows = useMemo(() => value?.rows ?? [], [value]);
  const indexed = useMemo(() => indexMyNotes(loadedRows), [loadedRows]);
  const hasAnyRated = useMemo(() => indexed.some((entry) => entry.isRated), [indexed]);
  const hasAnyUnrated = useMemo(() => indexed.some((entry) => !entry.isRated), [indexed]);
  const searchMatched = useMemo(() => matchMyNotesSearch(indexed, query), [indexed, query]);
  const counts = useMemo(() => countMyNotesRatings(searchMatched), [searchMatched]);
  const effectiveOrder: NotesSortOrder = hasAnyRated ? order : "latest";
  const visibleRows = useMemo(
    () => selectMyNotes(searchMatched, ratingFilter, effectiveOrder),
    [searchMatched, ratingFilter, effectiveOrder],
  );

  const hasFilters = query !== "" || ratingFilter !== "all";
  const hasActiveControls = hasFilters || effectiveOrder !== "latest";
  const showControls = value !== null && (loadedRows.length >= NOTES_FILTER_MIN_ROWS || hasActiveControls);
  const showRatingFilter = showControls && ((hasAnyRated && hasAnyUnrated) || ratingFilter !== "all");
  const showSort = showControls && hasAnyRated;
  const headingText = effectiveOrder === "highest"
    ? "Your notes, highest rated"
    : effectiveOrder === "lowest"
      ? "Your notes, lowest rated"
      : "Your notes, latest first";

  if (!hasAnyRated && order !== "latest") setOrder("latest");

  const said = value === null ? (busy ? "Loading…" : "") : loadedRows.length === 0 && !hasActiveControls ? "You have no tasting notes." : "";
  const drawn = JSON.stringify([value, said, problem?.words]);
  useLayoutEffect(() => { moved(); }, [moved, drawn]);
  useEffect(() => { top.current?.focus({ preventScroll: true }); }, []);

  // The note goes, so the reader goes on at what they did.
  useEffect(() => { if (last && mayGoOn(line.current)) line.current?.focus(); }, [last, mayGoOn]);

  const restoreFocus = useRef(false);
  const filterHadFocus = useRef(false);
  const wasVisible = useRef({ controls: showControls, rating: showRatingFilter, sort: showSort });
  useEffect(() => {
    const next = { controls: showControls, rating: showRatingFilter, sort: showSort };
    const prev = wasVisible.current;
    wasVisible.current = next;
    const anyCollapsed = (prev.controls && !next.controls) || (prev.rating && !next.rating) || (prev.sort && !next.sort);
    if (restoreFocus.current) {
      restoreFocus.current = false;
      filterHadFocus.current = false;
      (searchRef.current ?? top.current)?.focus();
    } else if (anyCollapsed) {
      const shouldRestore = filterHadFocus.current;
      if (!next.controls) filterHadFocus.current = false;
      const at = document.activeElement;
      if (shouldRestore && (!at || at === document.body)) {
        ((next.controls ? searchRef.current : null) ?? top.current)?.focus();
      }
    }
  }, [showControls, showRatingFilter, showSort, query, ratingFilter, order]);

  const beforeMore = useRef<ReadonlySet<string> | null>(null);
  const hadCount = useRef<number | null>(null);
  useEffect(() => {
    if (busy) return;
    if (beforeMore.current !== null) {
      const before = beforeMore.current;
      beforeMore.current = null;
      if (problem?.ofMore) return;
      const firstNewIndex = visibleRows.findIndex((note) => !before.has(note.noteId));
      const target = firstNewIndex >= 0
        ? (listEl.current?.children[firstNewIndex] as HTMLElement | undefined) ?? null
        : value?.next
          ? moreBtn.current
          : visibleRows.length > 0
            ? (listEl.current?.children[visibleRows.length - 1] as HTMLElement | undefined) ?? null
            : (searchRef.current ?? top.current);
      if (target && mayGoOn(target, moreBtn.current)) {
        if (firstNewIndex >= 0 && effectiveOrder === "latest") target.focus({ preventScroll: true });
        else if (firstNewIndex < 0 && value?.next) target.focus({ preventScroll: true });
        else target.focus();
      }
      return;
    }
    if (hadCount.current === null) return;
    const first = (listEl.current?.children[hadCount.current] as HTMLElement | undefined) ?? moreBtn.current;
    hadCount.current = null;
    if (mayGoOn(first, moreBtn.current)) first?.focus({ preventScroll: true });
  }, [busy, visibleRows, loadedRows.length, value?.next, problem?.ofMore, effectiveOrder, mayGoOn]);

  const readMore = () => {
    setSuppressMoreFocus(false);
    if (hasActiveControls) beforeMore.current = new Set(visibleRows.map((note) => note.noteId));
    else hadCount.current = loadedRows.length;
    void read("more");
  };

  const clearSearch = () => { restoreFocus.current = true; setQuery(""); };
  const clearAll = () => { restoreFocus.current = true; setQuery(""); setRatingFilter("all"); setOrder("latest"); };

  const canRetryMore = problem?.ofMore === true && (problem.code === "unknown" || problem.code === ACCOUNT_CHANGED);
  const emptyFilteredMessage = loadedRows.length === 0
    ? "No tasting notes are loaded right now."
    : canRetryMore
      ? "No loaded tasting note matches these filters. Try again below to load more, or clear filters."
      : problem?.ofMore
        ? "No loaded tasting note matches these filters."
        : value?.next
          ? "No loaded tasting note matches these filters. Show more of your notes to check older ones, or clear filters."
          : "No loaded tasting note matches these filters.";
  const liveStatus = !hasActiveControls || value === null ? ""
    : visibleRows.length === 0 ? emptyFilteredMessage
    : `Showing ${visibleRows.length} of ${loadedRows.length} loaded ${loadedRows.length === 1 ? "note" : "notes"}`;

  // About a note that has left the list or is hidden by active filters.
  const gone = sender.problem && !visibleRows.some(({ noteId }) => noteId === pressed) ? sender.problem : null;
  return (
    <>
      <p ref={line} role="status" tabIndex={-1} className="mt-sm text-control font-medium empty:hidden focus-ring">{last && isFresh ? last.words : ""}</p>
      {gone ? <div className="mt-sm"><ClubsProblem problem={gone} pressed={!suppressGoneFocus} /></div> : null}
      <p aria-live="polite" aria-atomic="true" className="sr-only">{liveStatus}</p>
      <div className="mt-lg">
        <h3 ref={top} tabIndex={-1} className="text-body-lg font-semibold focus-ring">{headingText}</h3>
        <p role="status" className="mt-sm text-control text-ink-soft empty:hidden">{said}</p>
        {problem && !problem.ofMore ? <div className="mt-sm"><ClubsProblem problem={problem} of="your notes" onRetry={() => void read()} /></div> : null}
        {showControls ? (
          <div
            onFocusCapture={() => {
              filterHadFocus.current = true;
              if (!problem?.ofMore) setSuppressMoreFocus(true);
              if (!gone) setSuppressGoneFocus(true);
            }}
            onBlurCapture={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                filterHadFocus.current = false;
                if (!problem?.ofMore) setSuppressMoreFocus(false);
                if (!gone) setSuppressGoneFocus(false);
              }
            }}
          >
            <MyNotesFilters
              searchRef={searchRef}
              ratingRef={ratingRef}
              sortRef={sortRef}
              query={query}
              onQuery={setQuery}
              onClearQuery={clearSearch}
              ratingFilter={ratingFilter}
              onRatingFilter={setRatingFilter}
              showRatingFilter={showRatingFilter}
              counts={counts}
              order={effectiveOrder}
              onOrder={setOrder}
              showSort={showSort}
              hasActiveControls={hasActiveControls}
              hasMatches={visibleRows.length > 0}
              onClearAll={clearAll}
            />
          </div>
        ) : null}
        {liveStatus && visibleRows.length > 0 ? (
          <p aria-hidden="true" className="mt-sm text-body-sm text-ink-soft">{liveStatus}</p>
        ) : null}
        {value !== null && (loadedRows.length > 0 || hasActiveControls) ? (
          <div className="mt-sm grid justify-items-start gap-sm">
            {visibleRows.length > 0 ? (
              <ul ref={listEl} className="w-full">
                {visibleRows.map((note) => (
                  <li key={note.noteId} tabIndex={-1} className="border-t border-rule py-xs text-control first:border-t-0 focus-ring">
                    <OwnNote
                      note={note}
                      isOld={isActed(note.noteId)}
                      onDone={() => { done({ words: "Your note is deleted." }); act(note.noteId); reread(); }}
                      sender={{ ...sender, problem: pressed === note.noteId ? sender.problem : null, send: (command) => { setPressed(note.noteId); setSuppressGoneFocus(false); drop(); return sender.send(command); } }}
                    />
                  </li>
                ))}
              </ul>
            ) : hasActiveControls ? (
              <div className="flex w-full flex-wrap items-center justify-between gap-sm rounded-card border border-rule bg-surface-raised p-md">
                <p className="text-control text-ink-soft">{emptyFilteredMessage}</p>
                <PressButton size="sm" onClick={clearAll}>Clear filters</PressButton>
              </div>
            ) : null}
            {problem?.ofMore ? <ClubsProblem problem={problem} onRetry={readMore} pressed={!suppressMoreFocus} /> : value.next ? <PressButton ref={moreBtn} busy={busy} onClick={readMore}>Show more of your notes</PressButton> : null}
          </div>
        ) : null}
      </div>
    </>
  );
}

function OwnNote({ note, sender, isOld, onDone }: { note: MyNoteRow; /** Its problem is about this note. */ sender: ClubsSender; /** It was deleted, and the list hasn't been read since. */ isOld: boolean; onDone: () => void }) {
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
