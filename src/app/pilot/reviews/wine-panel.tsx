"use client";

import type { ComponentType } from "react";

import type { Total } from "@/domains/pilot/reviews/port";
import { vintageWords, type NamedWine } from "@/domains/pilot/wines/port";

import type { WinePanelProps } from "../shell/wine-panels";
import { PagedRows, PanelSection, ReviewRow } from "./review-list";
import { Statements } from "./statements";
import { averageWords, totalWords } from "./review-words";
import { useReviewPages } from "./use-review-pages";
import { UNKNOWN } from "./reviews-api";

/** Ratings and notes on this wine: the averages, what people wrote, and what outside sources said. */
export const WinePanel: ComponentType<WinePanelProps> = ({ wineId, editionId, accountId }) => {
  const list = useReviewPages<"wine">({ view: "wine", wine: wineId, ...(editionId === null ? {} : { edition: editionId }) }, accountId);
  const { page, problem } = list;
  // Not built yet, no age answer yet, or no such page now: the page itself says so, or nothing has to be said.
  if (page === null && problem && problem.refused.code !== UNKNOWN) return null;

  return (
    <div className="grid gap-md">
      <PanelSection title="Reviews" status={page === null && problem === null ? "Loading…" : ""}>
        {page ? <Totals wine={page.wine} totals={page.totals} /> : null}
        <PagedRows list={list} rowKey={(row) => row.reviewId} older="Show earlier reviews" empty="No reviews to show yet.">
          {(row) => <ReviewRow review={row} names="writer" vintage={editionId === null} reader={page?.accountId ?? null} />}
        </PagedRows>
      </PanelSection>
      {/* Read after the reviews, so that after a fault "Try again" brings both. */}
      {page ? <Statements wineId={wineId} editionId={editionId} accountId={accountId} /> : null}
    </div>
  );
};

/** The average of the vintage first, when there is one on the page, and of all vintages together. */
function Totals({ wine, totals }: { wine: NamedWine; totals: { wine: Total; vintage: Total | null } }) {
  const lines: [name: string | null, Total][] = totals.vintage === null || wine.vintage === null ? [[null, totals.wine]] : [[vintageWords(wine.vintage), totals.vintage], ["All vintages", totals.wine]];
  return (
    <dl className="mt-xs grid gap-sm">
      {lines.map(([name, total], index) => (
        <div key={name ?? ""}>
          <dt className={name === null ? "sr-only" : "text-control font-medium first-letter:uppercase"}>{name ?? "Average"}</dt>
          <dd className="text-control text-ink-soft">
            {total.averageTenths === null ? null : <span className={`font-serif tabular-nums text-ink ${index === 0 ? "text-heading" : "text-subheading"}`}>{averageWords(total.averageTenths)} </span>}
            {totalWords(total)}
            {total === totals.wine && total.averageTenths !== null ? ". Each person counts once, with what they said last." : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}
