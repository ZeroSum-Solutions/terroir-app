"use client";

import { Check } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { MyMembership } from "@/domains/pilot/people/port";
import { cn } from "@/lib/utils";
import { useLeaveGuardWithWords } from "../setup/setup-api";
import { FailedRead } from "./failed-read";
import { FollowRow } from "./follow-row";
import { filterFollowItems, FOLLOW_SEARCH_MIN_ROWS, FollowSearch, indexFollowItems } from "./follow-search";
import { calledIn, VIEWS, WITHDRAWN, type FollowAct } from "./follow-words";
import { OK_NOTICE, RefusedLine, RISK_NOTICE } from "./form-parts";
import { NOT_READY, type FollowView } from "./people-api";
import { focusIsFree, useFocusTrail } from "./use-focus-trail";
import { useFollowActs } from "./use-follow-acts";
import { samePerson, useFollowList, type FollowItem } from "./use-follow-list";

const PAGE = "/pilot/people";
/** Those who wait for an answer come first. */
const ORDER: FollowView[] = ["requests", "followers", "following"];
const CHIP = "inline-flex min-h-11 items-center gap-xs rounded-pill border px-md text-control font-medium focus-ring forced-colors:aria-pressed:outline-2 forced-colors:aria-pressed:outline-solid forced-colors:aria-pressed:-outline-offset-4";

/** The reader's own three lists, one at a time. Nobody else can see any of them. */
export function FollowLists({ me, onSomeoneElse, onUnknown }: {
  me: Extract<MyMembership, { state: "joined" }>;
  /** `unknown`: something that was sent before still has no answer. */
  onSomeoneElse: (message: string, unknown: boolean) => void;
  /** True from sending until it is known what became of it. The page still knows it when these lists are gone. */
  onUnknown: (unknown: boolean) => void;
}) {
  const [view, setView] = useState<FollowView>("requests");
  const [query, setQuery] = useState("");
  const line = useRef<HTMLDivElement>(null), list = useRef<HTMLUListElement>(null);
  const searchRef = useRef<HTMLInputElement>(null), moreRef = useRef<HTMLButtonElement>(null), listWrapRef = useRef<HTMLDivElement>(null);
  const { act, acting, sending, heard, unknown, turnTo, lines } = useFollowActs(me, line, onSomeoneElse);
  const { shown, refused, turn, growing, showMore, readAgain, drop } = useFollowList(view, me, heard);
  const held = useLeaveGuardWithWords(sending, "Your answer is still being saved. Wait a moment, then leave.");
  useEffect(() => onUnknown(unknown), [unknown, onUnknown]);
  const latest = useRef(turn);
  useEffect(() => { latest.current = turn; });

  const loadedPeople = useMemo(() => shown?.people ?? [], [shown]);
  const indexed = useMemo(() => indexFollowItems(loadedPeople), [loadedPeople]);
  const visibleItems = useMemo(() => filterFollowItems(indexed, query), [indexed, query]);
  const hasSearch = query !== "";
  const showSearch = shown !== null && (loadedPeople.length >= FOLLOW_SEARCH_MIN_ROWS || hasSearch);

  // The answer takes the focus from the button that asked for it, which is gone or was busy. Someone who went on to another
  // part of the page stays there. While the page is held nothing in it can take the focus, so that waits.
  const pressed = useRef<Element | null>(null), answered = useRef(false);
  useEffect(() => {
    if (!answered.current || !line.current?.hasChildNodes() || line.current.closest("[hidden]")) return;
    answered.current = false;
    if (focusIsFree() || document.activeElement === pressed.current) line.current.focus();
  });
  /** After "Show earlier ones" the first of the new rows, and after "Try again" the first of all. */
  const goTo = useRef<number | null>(null);
  const beforeMore = useRef<ReadonlySet<string> | null>(null);
  const restoreSearch = useRef(false);
  const searchHadFocus = useRef(false);
  const wasShowingSearch = useRef(showSearch);

  useEffect(() => {
    const collapsed = wasShowingSearch.current && !showSearch;
    wasShowingSearch.current = showSearch;
    if (restoreSearch.current) {
      restoreSearch.current = false;
      searchHadFocus.current = false;
      (searchRef.current ?? listWrapRef.current)?.focus();
    } else if (collapsed) {
      const shouldRestore = searchHadFocus.current;
      searchHadFocus.current = false;
      if (shouldRestore && focusIsFree()) listWrapRef.current?.focus();
    }
  }, [showSearch, query]);

  useEffect(() => {
    if (shown === null || growing) return;
    if (beforeMore.current !== null) {
      const before = beforeMore.current;
      beforeMore.current = null;
      const firstNewIndex = visibleItems.findIndex((entry) => !before.has(entry.key));
      if (focusIsFree() || document.activeElement === moreRef.current) {
        if (firstNewIndex >= 0) {
          (list.current?.children[firstNewIndex] as HTMLElement | undefined)?.focus();
        } else if (shown.next) {
          moreRef.current?.focus({ preventScroll: true });
        } else if (visibleItems.length > 0) {
          (list.current?.children[visibleItems.length - 1] as HTMLElement | undefined)?.focus();
        } else {
          (searchRef.current ?? listWrapRef.current)?.focus();
        }
      }
      return;
    }
    if (goTo.current === null) return;
    const row = list.current?.children[goTo.current] as HTMLElement | undefined;
    goTo.current = null;
    if (focusIsFree()) row?.focus();
  }, [shown, growing, visibleItems]);
  const trail = useFocusTrail();

  async function answer(item: FollowItem, what: FollowAct) {
    pressed.current = document.activeElement;
    const over = await act(item, what, view, () => latest.current);
    if (over === null) return;
    answered.current = true;
    if (over) drop(item, view);
    readAgain();
  }

  function clearSearch() {
    restoreSearch.current = true;
    setQuery("");
  }

  const { label, about, empty } = VIEWS[view];
  const canRetry = refused !== null && refused.code !== NOT_READY;
  const emptySearchMessage = loadedPeople.length === 0
    ? "Nobody is loaded in this list right now."
    : canRetry
      ? "Nobody loaded here matches that search. Try again below to load earlier ones, or clear search."
      : refused !== null
        ? "Nobody loaded here matches that search."
        : shown?.next
          ? "Nobody loaded here matches that search. Show earlier ones to check further back, or clear search."
          : "Nobody loaded here matches that search.";
  const liveStatus = !hasSearch || shown === null ? ""
    : visibleItems.length === 0 ? emptySearchMessage
    : `Showing ${visibleItems.length} of ${loadedPeople.length} loaded ${loadedPeople.length === 1 ? "person" : "people"}`;

  // Hidden names from the same minute are called the same.
  const names = loadedPeople.map(calledIn);
  const called = (name: string, index: number) => names.indexOf(name) === names.lastIndexOf(name) ? name : `${name}, row ${index + 1}`;
  return (
    <section aria-labelledby="follow-lists" tabIndex={-1} {...trail} className="grid gap-sm outline-none">
      <h2 id="follow-lists" className="font-serif text-subheading">Who follows whom</h2>
      <p className="text-control text-ink-soft">Only you can see these lists.</p>
      <div role="group" aria-labelledby="follow-lists" className="flex flex-wrap gap-xs">
        {ORDER.map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={name === view}
            onClick={() => { if (name !== view) { setView(name); setQuery(""); beforeMore.current = null; goTo.current = null; turnTo(); } }}
            className={cn(CHIP, name === view ? "border-transparent bg-surface-inverse text-on-inverse" : "border-rule-strong bg-surface text-ink")}
          >
            {name === view ? <Check size={16} strokeWidth={2.25} aria-hidden="true" className="shrink-0" /> : null}
            <span>{VIEWS[name].label}</span>
          </button>
        ))}
      </div>
      {held}
      <div ref={line} tabIndex={-1} className="grid gap-xs outline-none empty:hidden">
        {lines(view).map((one) => "refused" in one ? <RefusedLine key={one.key} refused={one.refused} page={PAGE} />
          : <p key={one.key} role={one.ok ? "status" : "alert"} className={cn(one.ok ? OK_NOTICE : RISK_NOTICE, "wrap-anywhere")}>{one.text}</p>)}
      </div>
      {/* Mounted outside the list container so live announcements stay reliable without changing empty-list text assertions. */}
      <p aria-live="polite" aria-atomic="true" className="sr-only">{liveStatus}</p>
      <div ref={listWrapRef} tabIndex={-1} className="grid gap-sm outline-none">
        {shown === null ? refused ? null : <p role="status" className="text-control text-ink-soft">Loading…</p> : loadedPeople.length === 0 && !shown.next && !hasSearch ? <p className="text-control text-ink-soft">{empty}</p> : (
          <>
            <p className="text-control text-ink-soft">{me.consent === "withdrawn" && view !== "following" ? WITHDRAWN : about}</p>
            {showSearch ? (
              <div
                onFocusCapture={() => { searchHadFocus.current = true; }}
                onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) searchHadFocus.current = false; }}
              >
                <FollowSearch searchRef={searchRef} listLabel={label} query={query} onQuery={setQuery} onClear={clearSearch} />
              </div>
            ) : null}
            {liveStatus && visibleItems.length > 0 ? (
              <p aria-hidden="true" className="text-body-sm text-ink-soft">{liveStatus}</p>
            ) : null}
            {visibleItems.length > 0 ? (
              <ul ref={list} aria-label={label} className="border-t border-rule">
                {visibleItems.map(({ item, index, key }) => (
                  // A closed profile has no id, and its row has no state to mix up. With another date it is a new row, which asks again.
                  <FollowRow
                    key={key}
                    view={view}
                    item={item}
                    who={called(names[index], index)}
                    busy={sending}
                    sending={acting !== null && samePerson(acting.item, item) ? acting.what : null}
                    onAct={(what) => void answer(item, what)}
                  />
                ))}
              </ul>
            ) : hasSearch ? (
              <div className="flex flex-wrap items-center justify-between gap-sm rounded-card border border-rule bg-surface-raised p-md">
                <p className="text-control text-ink-soft">{emptySearchMessage}</p>
                <PressButton size="sm" onClick={clearSearch}>Clear search</PressButton>
              </div>
            ) : null}
          </>
        )}
        <div tabIndex={-1} className="outline-none empty:hidden">
          {refused ? <FailedRead refused={refused} page={PAGE} onRetry={() => { if (!hasSearch) goTo.current ??= 0; readAgain(); }} />
            : shown?.next ? (
              <PressButton
                ref={moreRef}
                busy={growing}
                onClick={() => {
                  if (hasSearch) beforeMore.current = new Set(visibleItems.map((entry) => entry.key));
                  else goTo.current = loadedPeople.length;
                  showMore();
                }}
              >
                {growing ? "Loading…" : "Show earlier ones"}
              </PressButton>
            ) : null}
        </div>
      </div>
    </section>
  );
}
