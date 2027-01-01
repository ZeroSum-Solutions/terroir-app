"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { PriceRow } from "@/domains/pilot/reviews/port";
import { AskFirst } from "../feed/ask-first";
import { priceWords } from "../market/market-words";
import { OK_NOTICE } from "../people/form-parts";
import { focusIsFree, useFocusTrail } from "../people/use-focus-trail";
import { ReportButton } from "../safety/report-button";
import { CARD } from "../setup/setup-api";
import type { WinePanelProps } from "../shell/wine-panels";
import { ListEnd } from "./list-end";
import {
  countPriceCurrencies,
  indexPrices,
  listPriceCurrencies,
  matchPriceSearch,
  PRICE_FILTER_MIN_ROWS,
  PriceFilters,
  selectPrices,
  type PriceSortOrder,
} from "./price-filters";
import { PriceForm } from "./price-form";
import { countOf, dateWords, PRICES_ARE, rangeWords, vintageLabel } from "./reviews-words";
import styles from "./reviews.module.css";
import { useReviews, useReviewsCommand, type ReviewsSender } from "./use-reviews";
import { goOnAtRow, SignInFor } from "./wine-reviews";

/** What members paid: a range for each vintage and currency, then each price. */
export function WinePrices({ wineId, editionId, accountId }: WinePanelProps) {
  const id = useId(), headingRef = useRef<HTMLHeadingElement>(null), rows = useRef<HTMLUListElement>(null);
  const status = useRef<HTMLDivElement>(null), detailsRef = useRef<HTMLDetailsElement>(null), summaryRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null), sortRef = useRef<HTMLSelectElement>(null), listEndRef = useRef<HTMLDivElement>(null);
  const trail = useFocusTrail();
  const list = useReviews({ view: "prices", wineId, ...(editionId === null ? {} : { editionId }) }, accountId);
  const sender = useReviewsCommand(accountId ?? "");
  const [adding, setAdding] = useState<{ editionId: string | null } | null>(null);
  const [told, setTold] = useState<string | null>(null);

  const scopeKey = `${wineId}:${editionId ?? "all"}`;
  const [shownScope, setShownScope] = useState(scopeKey);
  const [query, setQuery] = useState("");
  const [currency, setCurrency] = useState("all");
  const [order, setOrder] = useState<PriceSortOrder>("recent");
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  if (shownScope !== scopeKey) {
    setShownScope(scopeKey);
    setQuery("");
    setCurrency("all");
    setOrder("recent");
    setUserOpen(null);
  }

  const restoreFocus = useRef(false);
  const filterHadFocus = useRef(false);
  const beforeMore = useRef<ReadonlySet<string> | null>(null);

  const { body } = list;
  const loadedRows = useMemo(() => body?.rows ?? [], [body]);
  const withVintage = editionId === null;
  const indexed = useMemo(() => indexPrices(loadedRows), [loadedRows]);
  const currencies = useMemo(() => listPriceCurrencies(indexed, currency), [indexed, currency]);
  const canSortByPrice = currency !== "all" || currencies.length <= 1;
  const effectiveOrder: PriceSortOrder = canSortByPrice ? order : "recent";
  const searchMatched = useMemo(() => matchPriceSearch(indexed, query), [indexed, query]);
  const counts = useMemo(() => countPriceCurrencies(searchMatched, currencies), [searchMatched, currencies]);
  const visiblePrices = useMemo(
    () => selectPrices(searchMatched, currency, effectiveOrder, canSortByPrice),
    [searchMatched, currency, effectiveOrder, canSortByPrice],
  );

  const hasFilters = query !== "" || currency !== "all";
  const hasActiveControls = hasFilters || effectiveOrder !== "recent";
  const hasOwnPrice = loadedRows.some(({ own }) => own);
  const isDetailsOpen = userOpen ?? hasOwnPrice;
  const showDetails = list.isShown && body !== null && (loadedRows.length > 0 || hasActiveControls);
  const showControls = showDetails && (loadedRows.length >= PRICE_FILTER_MIN_ROWS || hasActiveControls);
  const showCurrencyChips = showControls && (currencies.length >= 2 || currency !== "all");
  const showSort = showControls && canSortByPrice;

  const emptyFilteredMessage = loadedRows.length === 0
    ? "No prices are loaded right now."
    : body?.next
      ? "No loaded price matches these filters. Show more prices to check older ones, or clear filters."
      : "No loaded price matches these filters.";
  const liveStatus = !hasActiveControls || body === null ? ""
    : visiblePrices.length === 0 ? emptyFilteredMessage
    : `Showing ${visiblePrices.length} of ${loadedRows.length} loaded ${loadedRows.length === 1 ? "price" : "prices"}`;

  const wasVisible = useRef({ controls: showControls, currencies: showCurrencyChips, sort: showSort });
  useEffect(() => {
    const next = { controls: showControls, currencies: showCurrencyChips, sort: showSort };
    const prev = wasVisible.current;
    wasVisible.current = next;
    const anyCollapsed = (prev.controls && !next.controls) || (prev.currencies && !next.currencies) || (prev.sort && !next.sort);
    const detailsOpen = detailsRef.current?.open ?? false;
    if (restoreFocus.current) {
      restoreFocus.current = false;
      filterHadFocus.current = false;
      ((detailsOpen ? searchRef.current : null) ?? summaryRef.current ?? headingRef.current)?.focus();
    } else if (anyCollapsed) {
      const shouldRestore = filterHadFocus.current;
      if (!next.controls) filterHadFocus.current = false;
      if (shouldRestore && focusIsFree()) {
        ((detailsOpen && next.controls ? searchRef.current : null) ?? summaryRef.current ?? headingRef.current)?.focus();
      }
    }
  }, [showControls, showCurrencyChips, showSort, hasActiveControls, query]);

  useEffect(() => {
    if (list.task === "more") {
      beforeMore.current ??= new Set(visiblePrices.map((price) => price.priceId));
      return;
    }
    if (beforeMore.current === null) return;
    const before = beforeMore.current;
    beforeMore.current = null;
    if (list.problem !== null) return;
    const section = headingRef.current?.closest("section");
    const moreButton = listEndRef.current?.querySelector<HTMLButtonElement>("button");
    if (!focusIsFree() && document.activeElement !== moreButton && document.activeElement !== section) return;
    const firstNewIndex = visiblePrices.findIndex((price) => !before.has(price.priceId));
    if (firstNewIndex >= 0) {
      if (effectiveOrder === "recent") goOnAtRow(rows.current, firstNewIndex);
      else rows.current?.querySelectorAll<HTMLElement>(":scope > li")[firstNewIndex]?.focus();
    } else if (hasFilters && body?.next) {
      moreButton?.focus({ preventScroll: true });
    } else {
      (rows.current ?? summaryRef.current ?? headingRef.current)?.focus({ preventScroll: true });
    }
  }, [list.task, list.problem, visiblePrices, hasFilters, effectiveOrder, body?.next]);

  if (!list.isShown) return null;
  // Said outside the list of each price, which may be closed.
  const allFailed = list.problem?.task === "all";

  async function saved(words: string) {
    await list.again();
    setAdding(null);
    setTold(words);
    requestAnimationFrame(() => status.current?.focus({ preventScroll: true }));
  }

  function selectCurrency(nextCurrency: string) {
    setCurrency(nextCurrency);
    if (nextCurrency === "all" && currencies.length > 1) setOrder("recent");
  }

  function clearSearch() {
    restoreFocus.current = true;
    setQuery("");
  }

  function clearAll() {
    restoreFocus.current = true;
    setQuery("");
    setCurrency("all");
    setOrder("recent");
  }

  return (
    <section aria-labelledby={id} tabIndex={-1} {...trail} className={`${CARD} grid justify-items-start gap-md outline-none`}>
      <h2 id={id} ref={headingRef} tabIndex={-1} className="font-serif text-heading-sm font-bold focus-ring">Prices</h2>
      {body ? (
        <>
          {body.ranges.length > 0 ? (
            <ul aria-label="Price ranges" className="w-full">
              {body.ranges.map((range) => (
                <li key={`${range.editionId} ${range.currency}`} className={styles.priceRow}>
                  <span className="text-control font-medium">{vintageLabel(range.vintage)}</span>
                  <span className="text-control"><span className={styles.figure}>{rangeWords(range)}</span> <span className="text-ink-soft">({countOf(range.count, "price", "prices")})</span></span>
                </li>
              ))}
            </ul>
          ) : <p className="text-control text-ink-soft">{body.rows.length > 0 ? "No prices from the last two years." : "No prices yet."}</p>}
          <p className="text-body-sm text-ink-soft">{PRICES_ARE}</p>
        </>
      ) : list.task === "all" ? <p role="status" className="text-control text-ink-soft">Loading prices…</p> : null}
      <div ref={status} tabIndex={-1} role="status" className="outline-none empty:hidden">{told ? <p className={OK_NOTICE}>{told}</p> : null}</div>
      {accountId === null ? <SignInFor>Sign in to add a price</SignInFor>
        : adding ? <PriceForm wineId={wineId} editionId={adding.editionId} isElsewhere={adding.editionId !== editionId} sender={sender} onSaved={() => void saved("Your price is saved.")} onClose={() => setAdding(null)} />
          : body ? <PressButton onClick={() => { setTold(null); setAdding({ editionId }); }}>Add a price</PressButton> : null}
      {/* Kept mounted outside details so screen readers announce filter and zero-result transitions reliably. */}
      <p aria-live="polite" aria-atomic="true" className="sr-only">{liveStatus}</p>
      {showDetails ? (
        <details
          ref={detailsRef}
          className="w-full"
          open={isDetailsOpen}
          onToggle={(event) => setUserOpen(event.currentTarget.open)}
        >
          <summary ref={summaryRef} className="min-h-11 cursor-pointer py-2.5 text-control font-medium focus-ring">Each price</summary>
          {showControls ? (
            <div
              className="w-full"
              onFocusCapture={() => { filterHadFocus.current = true; }}
              onBlurCapture={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) filterHadFocus.current = false;
              }}
            >
              <PriceFilters
                searchRef={searchRef}
                sortRef={sortRef}
                query={query}
                onQuery={setQuery}
                onClearQuery={clearSearch}
                currency={currency}
                onCurrency={selectCurrency}
                currencies={currencies}
                showCurrencyChips={showCurrencyChips}
                counts={counts}
                order={effectiveOrder}
                onOrder={setOrder}
                canSortByPrice={canSortByPrice}
                hasActiveControls={hasActiveControls}
                hasMatches={visiblePrices.length > 0}
                withVintage={withVintage}
                onClearAll={clearAll}
              />
            </div>
          ) : null}
          {liveStatus && visiblePrices.length > 0 ? (
            <p aria-hidden="true" className="mb-xs text-body-sm text-ink-soft">{liveStatus}</p>
          ) : null}
          {visiblePrices.length > 0 ? (
            <ul ref={rows} tabIndex={-1} className="outline-none">
              {visiblePrices.map((price) => (
                <li key={price.priceId} tabIndex={-1} className="border-t border-rule py-sm outline-none">
                  <PriceEntry price={price} accountId={accountId} sender={sender} onDeleted={() => saved("Your price is deleted.")} onUnknown={() => void list.again()} />
                </li>
              ))}
            </ul>
          ) : hasActiveControls ? (
            <div className="my-sm flex w-full flex-wrap items-center justify-between gap-sm rounded-card border border-rule bg-surface-raised p-md">
              <p className="text-control text-ink-soft">{emptyFilteredMessage}</p>
              <PressButton size="sm" onClick={clearAll}>Clear filters</PressButton>
            </div>
          ) : null}
          {allFailed ? null : (
            <div ref={listEndRef}>
              <ListEnd list={list} hasMore={body !== null && body.next !== null} words="Show more prices" onMore={() => undefined} />
            </div>
          )}
        </details>
      ) : null}
      {allFailed ? <ListEnd list={list} hasMore={false} words="" onMore={() => {}} /> : null}
    </section>
  );
}

function PriceEntry({ price: { priceId, vintage, price, shop, seenOn, own }, accountId, sender, onDeleted, onUnknown }: {
  price: PriceRow; accountId: string | null; sender: ReviewsSender; onDeleted: () => Promise<void>; onUnknown: () => void;
}) {
  const slot = `delete:${priceId}`, words = priceWords(price);
  return (
    <div className="grid justify-items-start gap-xs text-control">
      <p><span className={styles.figure}>{words}</span>, {vintageLabel(vintage).toLowerCase()}</p>
      <p className="text-ink-soft wrap-anywhere"><bdi>{shop}</bdi>, {dateWords(seenOn)}</p>
      {own ? (
        <AskFirst name="Delete" label={`Delete your price of ${words}`} ask="You added this price. It goes for everybody, and that can't be undone." yes="Delete it" keep="Keep it" busy={sender.busy} sending={sender.sending === slot}
          onYes={async () => {
            const outcome = await sender.send(slot, { kind: "delete_price", priceId });
            if (outcome?.ok) await onDeleted(); else if (outcome?.maybe) onUnknown();
            return outcome;
          }} />
      ) : <ReportButton item={{ kind: "wine_price", id: priceId }} accountId={accountId} />}
    </div>
  );
}
