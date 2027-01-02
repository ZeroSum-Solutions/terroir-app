"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { guarded } from "@/lib/pilot/guarded-link";
import { PILOT_UUID } from "@/lib/pilot/scope-context";

import { choiceTails } from "../collection/choice-names";
import { useFocusTrail } from "../people/use-focus-trail";
import { useRetryOnReconnect } from "../shell/connection-notice";
import type { Refused } from "./bottles-api";
import { bottlesAddress } from "./bottles-address";
import {
  buildGoneStatusChips,
  GONE_FILTER_MIN_ROWS,
  GoneBottleFilters,
  goneRowWords,
  indexGoneBottles,
  matchGoneSearch,
  selectGoneBottles,
  type GoneStatusFilter,
} from "./gone-filters";
import { Failed, SignedInOnly } from "./signed-in-only";
import { ToCollection } from "./to-collection";
import { useBottlePages } from "./use-bottle-pages";
import { focusIsFree, useGoOn } from "./use-go-on";

const TITLE = "Bottles that left";
const FAILED = "We couldn’t load these bottles. Check the connection, then try again.", OVER = "We couldn’t load more of these bottles. Try again to load them from the start.";

/** The reader's own bottles that are no longer in their collection. No other page has them, so without this one a bottle that turns up again couldn't be put back. `tenantId` only names the collection to go back to. */
export function GoneBottles({ tenantId }: { tenantId: string | null }) {
  const from = PILOT_UUID.safeParse(tenantId).data ?? null;
  return <SignedInOnly title={TITLE} back={bottlesAddress(from)}>{(accountId, check) => <Gone key={accountId} accountId={accountId} check={check} from={from} />}</SignedInOnly>;
}

/** Refusals that another try can't change. After any other it can: it also asks again who is here. */
const FINAL: ReadonlySet<string> = new Set<Refused["code"]>(["not_ready", "SETUP_ACTOR_DISABLED"]);

function Gone({ accountId, check, from }: { accountId: string; check: number; from: string | null }) {
  const { held, task, problem, read } = useBottlePages({ view: "gone" }, accountId, check);
  const heading = useRef<HTMLHeadingElement>(null), list = useRef<HTMLUListElement>(null), retry = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null), moreRef = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<GoneStatusFilter>("all");
  const goOn = useGoOn(list, retry, task !== null);
  const isFinal = problem !== null && FINAL.has(problem.refused.code), failed = isFinal ? null : problem;

  const rows = useMemo(() => held?.rows ?? [], [held]);
  const isMore = held !== null && held.last.next !== null;
  const tailOf = useMemo(
    () => choiceTails(rows.map((bottle) => ({ id: bottle.bottleId, name: Object.values(goneRowWords(bottle)).join("\n") }))),
    [rows],
  );
  const indexed = useMemo(() => indexGoneBottles(rows, tailOf), [rows, tailOf]);
  const searchMatched = useMemo(() => matchGoneSearch(indexed, query), [indexed, query]);
  const chips = useMemo(() => buildGoneStatusChips(indexed, searchMatched, statusFilter), [indexed, searchMatched, statusFilter]);
  const visibleRows = useMemo(() => selectGoneBottles(searchMatched, statusFilter), [searchMatched, statusFilter]);

  const hasFilters = query !== "" || statusFilter !== "all";
  const showControls = held !== null && (rows.length >= GONE_FILTER_MIN_ROWS || hasFilters);
  const showChips = showControls && chips.length > 0;

  const restoreFocus = useRef(false);
  const filterHadFocus = useRef(false);
  const wasVisible = useRef({ controls: showControls, chips: showChips });
  const beforeMore = useRef<{ ids: ReadonlySet<string>; focus: Element | null } | null>(null);

  useEffect(() => {
    const next = { controls: showControls, chips: showChips };
    const prev = wasVisible.current;
    wasVisible.current = next;
    const anyCollapsed = (prev.controls && !next.controls) || (prev.chips && !next.chips);
    if (restoreFocus.current) {
      restoreFocus.current = false;
      filterHadFocus.current = false;
      (searchRef.current ?? heading.current)?.focus();
    } else if (anyCollapsed) {
      const shouldRestore = filterHadFocus.current;
      if (!next.controls) filterHadFocus.current = false;
      const at = document.activeElement;
      if (shouldRestore && (!at || at === document.body)) {
        ((next.controls ? searchRef.current : null) ?? heading.current)?.focus();
      }
    }
  }, [showControls, showChips, query, statusFilter]);

  useEffect(() => {
    if (beforeMore.current === null || task !== null) return;
    const { ids, focus } = beforeMore.current;
    beforeMore.current = null;
    const section = heading.current?.closest("section") ?? null;
    if (!focusIsFree(section, focus)) return;
    if (failed !== null) {
      retry.current?.focus({ preventScroll: true });
      return;
    }
    const firstNewIndex = visibleRows.findIndex(({ bottle }) => !ids.has(bottle.bottleId));
    if (firstNewIndex >= 0) {
      (list.current?.children[firstNewIndex] as HTMLElement | undefined)?.focus({ preventScroll: true });
    } else if (isMore && problem === null) {
      moreRef.current?.focus({ preventScroll: true });
    } else if (visibleRows.length > 0) {
      (list.current?.children[visibleRows.length - 1] as HTMLElement | undefined)?.focus();
    } else {
      (searchRef.current ?? heading.current)?.focus();
    }
  }, [task, failed, visibleRows, isMore, problem]);

  function again(isOnButton: boolean) {
    if (failed === null) return;
    // The button goes while the list is read.
    if (isOnButton && failed.task === "more") {
      if (hasFilters) beforeMore.current = { ids: new Set(visibleRows.map(({ bottle }) => bottle.bottleId)), focus: document.activeElement };
      else goOn();
    } else if (isOnButton) {
      heading.current?.focus({ preventScroll: true });
    }
    void read(failed.task);
  }
  useRetryOnReconnect(failed !== null, () => again(document.activeElement === retry.current));
  // After the effects that move the focus themselves. A return to the tab reads again, and then "Try again" goes, or a row that was put back elsewhere.
  const trail = useFocusTrail();

  const clearSearch = () => { restoreFocus.current = true; setQuery(""); };
  const clearAll = () => { restoreFocus.current = true; setQuery(""); setStatusFilter("all"); };

  const emptyFilteredMessage = rows.length === 0
    ? "No bottles are loaded right now."
    : failed !== null
      ? failed.task === "more"
        ? "No loaded bottle matches these filters. Try again below to load more, or clear filters."
        : "No loaded bottle matches these filters. Try again below to reload from the start, or clear filters."
      : isMore && problem === null
        ? "No loaded bottle matches these filters. Show more bottles to check further back, or clear filters."
        : "No loaded bottle matches these filters.";
  const liveStatus = !hasFilters || held === null ? ""
    : visibleRows.length === 0 ? emptyFilteredMessage
    : `Showing ${visibleRows.length} of ${rows.length} loaded ${rows.length === 1 ? "bottle" : "bottles"}`;

  return (
    <section aria-labelledby="gone" tabIndex={-1} className="focus-ring" {...trail}>
      <h1 ref={heading} id="gone" tabIndex={-1} className="font-serif focus-ring">{TITLE}</h1>
      <p aria-live="polite" aria-atomic="true" className="sr-only">{liveStatus}</p>
      <div className="my-md grid justify-items-start gap-md">
        {rows.length === 0 && task !== null ? <p role="status" className="text-control text-ink-soft">Loading…</p> : null}
        {/* Said only when it is known, and aloud, because whoever tried again waits for it. */}
        {held !== null && rows.length === 0 && !isMore && task === null && problem === null && !hasFilters ? <p role="status" className="text-control">None of your bottles has left.</p> : null}
        {rows.length > 0 ? (
          <>
            <p className="text-control">These are no longer in your collection. Open one to see where it has been. A sealed bottle that you took out can be put back there.</p>
            <p className="text-control text-ink-soft">Only you can see this.</p>
          </>
        ) : null}
        {showControls ? (
          <div
            className="w-full"
            onFocusCapture={() => { filterHadFocus.current = true; }}
            onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) filterHadFocus.current = false; }}
          >
            <GoneBottleFilters
              searchRef={searchRef}
              query={query}
              onQuery={setQuery}
              onClearQuery={clearSearch}
              status={statusFilter}
              chips={chips}
              onStatus={setStatusFilter}
              hasFilters={hasFilters}
              hasMatches={visibleRows.length > 0}
              onClearAll={clearAll}
            />
          </div>
        ) : null}
        {liveStatus && visibleRows.length > 0 ? (
          <p aria-hidden="true" className="text-body-sm text-ink-soft">{liveStatus}</p>
        ) : null}
        {visibleRows.length > 0 ? (
          <ul ref={list} className="w-full">
            {visibleRows.map(({ bottle, what, now, tail }) => (
              <li key={bottle.bottleId} tabIndex={-1} className="border-t border-rule focus-ring">
                <Row href={bottlesAddress(from, bottle.bottleId)} what={what} now={now} tail={tail} />
              </li>
            ))}
          </ul>
        ) : held !== null && hasFilters ? (
          <div className="flex w-full flex-wrap items-center justify-between gap-sm rounded-card border border-rule bg-surface-raised p-md">
            <p className="text-control text-ink-soft">{emptyFilteredMessage}</p>
            <PressButton size="sm" onClick={clearAll}>Clear filters</PressButton>
          </div>
        ) : null}
        {isMore && problem === null ? (
          // While all of it is read again, on a return to the tab, a disabled button would lose the focus.
          <PressButton
            ref={moreRef}
            busy={task === "more"} aria-disabled={task === "all" || undefined} className="aria-disabled:cursor-not-allowed aria-disabled:text-ink-disabled"
            onClick={() => {
              if (task === null) {
                if (hasFilters) beforeMore.current = { ids: new Set(visibleRows.map(({ bottle }) => bottle.bottleId)), focus: document.activeElement };
                else goOn();
                void read("more");
              }
            }}
          >Show more bottles</PressButton>
        ) : null}
        {failed !== null ? <Failed retry={retry} words={failedWords(failed.refused, rows.length > 0)} onRetry={() => again(true)} /> : null}
        {isFinal ? <p role="alert" className="text-control">{problem.refused.words}</p> : null}
        <ToCollection words="Go to your collection" from={from} />
      </div>
    </section>
  );
}

function failedWords({ code, words }: Refused, hasRows: boolean): string {
  if (code === "BOTTLES_REQUEST_INVALID" && hasRows) return OVER;
  return code === "BOTTLES_REQUEST_INVALID" || code === "unknown" ? FAILED : words;
}

function Row({ href, what, now, tail }: ReturnType<typeof goneRowWords> & { href: string; /** The end of its id, when another row has the same words. */ tail: string }) {
  return (
    <Link href={href} prefetch={false} onClick={guarded(href)} className="block min-h-11 py-sm text-control wrap-anywhere focus-ring">
      <span className="font-medium underline">{what}</span>{" "}
      <span className="block text-ink-soft">{now}{tail ? `. Bottle ID ${tail}` : ""}</span>
    </Link>
  );
}
