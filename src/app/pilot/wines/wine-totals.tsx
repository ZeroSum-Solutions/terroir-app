"use client";

import { useEffect, useRef, useState } from "react";

import { TOTALS_MAX, type ReviewsRead } from "@/domains/pilot/reviews/port";
import { readReviews } from "../reviews/reviews-api";
import { countOf, rangeWords } from "../reviews/reviews-words";
import { useSessionRevision } from "../setup/setup-api";

export type WineTotals = ReviewsRead<"totals">["rows"][number];
type Read = { of: string; rows: ReadonlyMap<string, WineTotals> };

/**
 * What members rated and paid, for the wines of a list. It only adds to a list that is complete without it, so a fault says
 * nothing. A part of the list that is read already isn't asked for again, until the sign-in changes.
 */
export function useTotals(wineIds: readonly string[], accountId: string | null): ReadonlyMap<string, WineTotals> {
  const { changes } = useSessionRevision();
  const of = `${changes} ${accountId}`, ids = wineIds.join(",");
  const [read, setRead] = useState<Read>({ of, rows: new Map() });
  const answered = useRef({ of, ids: new Set<string>() });
  useEffect(() => {
    if (answered.current.of !== of) answered.current = { of, ids: new Set() };
    const stop = new AbortController(), known = answered.current.ids, all = ids === "" ? [] : ids.split(",").filter((id) => !known.has(id));
    for (let from = 0; from < all.length; from += TOTALS_MAX) {
      const asked = all.slice(from, from + TOTALS_MAX);
      void readReviews({ view: "totals", wineIds: asked }, accountId, stop.signal).then((sent) => {
        if (stop.signal.aborted || !sent.ok) return;
        for (const id of asked) known.add(id);
        setRead((before) => ({ of, rows: new Map([...(before.of === of ? before.rows : []), ...sent.data.rows.map((row) => [row.wineId, row] as const)]) }));
      });
    }
    return () => stop.abort();
  }, [ids, accountId, of]);
  return read.of === of ? read.rows : NONE;
}
const NONE: ReadonlyMap<string, WineTotals> = new Map();

/** The number is for the eye, the words for whoever hears the page. */
export function Stars({ average }: { average: number }) {
  const shown = average.toFixed(1);
  return <span className="font-semibold"><span aria-hidden="true">★ {shown}</span><span className="sr-only">{shown} of 5 stars</span></span>;
}

/** One line: the average once enough people rated it, how many did, and the range of prices in the currency with the most. */
export function TotalsLine({ totals }: { totals: WineTotals | undefined }) {
  if (!totals) return null;
  const { rating: { count, average }, prices: [price] } = totals;
  if (count === 0 && !price) return null;
  return (
    <span className="flex flex-wrap gap-x-sm">
      {average === null ? null : <Stars average={average} />}
      {count === 0 ? null : <span className="text-ink-soft">{countOf(count, "rating", "ratings")}</span>}
      {price ? <span className="font-medium">{rangeWords(price)}</span> : null}
    </span>
  );
}
