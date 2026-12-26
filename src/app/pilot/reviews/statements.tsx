"use client";

import { STATEMENT_SOURCES, type Statement } from "@/domains/pilot/reviews/port";
import { CONFIDENCE, vintageWords } from "@/domains/pilot/wines/port";

import { Note } from "./review-parts";
import { PagedRows, PanelSection } from "./review-list";
import { saidOnWords } from "./review-words";
import { useReviewPages } from "./use-review-pages";

/** What outside sources said about this wine, by the date they said it. Each keeps its own scale, and none is in the average. */
export function Statements({ wineId, editionId, accountId }: { wineId: string; editionId: string | null; accountId: string | null }) {
  const list = useReviewPages<"statements">({ view: "statements", wine: wineId, ...(editionId === null ? {} : { edition: editionId }) }, accountId);
  // Extra to the page: with nothing to show, or no answer the first time, it takes no room.
  if (list.rows.length === 0) return null;
  return (
    <PanelSection title="From other sources">
      <p className="mt-xs text-control text-ink-soft">Each on its own scale. They don’t count in the average above.</p>
      <PagedRows list={list} rowKey={(row) => row.statementId} older="Show earlier statements" empty="">
        {(row) => <OneStatement statement={row} vintage={editionId === null} />}
      </PagedRows>
    </PanelSection>
  );
}

const OUTSIDE_LINK = "inline-flex min-h-11 items-center underline focus-ring";

function OneStatement({ statement, vintage }: { statement: Statement; vintage: boolean }) {
  const { wine, source, link, confidence, rating, saidOn, words } = statement;
  const { name, url, licence, scale } = STATEMENT_SOURCES[source];
  const place = link ?? url;
  return (
    <article>
      <p className="font-medium">{name}{vintage ? <span className="font-normal text-ink-soft"> · {wine.vintage === null ? "vintage not given" : vintageWords(wine.vintage)}</span> : null}</p>
      {rating === null ? null : (
        <p>
          <span className="font-serif text-subheading tabular-nums">{rating.value}</span> on a scale from {scale.min} to {scale.max}
          {rating.ratings === null ? "" : `, from ${rating.ratings.toLocaleString("en-US")} ${rating.ratings === 1 ? "rating" : "ratings"}`}
        </p>
      )}
      {words === null ? null : <Note>{`“${words}”`}</Note>}
      <p className="mt-xs text-ink-soft">{saidOnWords(saidOn)}. {CONFIDENCE[confidence]}.</p>
      <p className="text-ink-soft">Licence: {licence}</p>
      {place ? <a href={place} target="_blank" rel="noopener noreferrer nofollow" className={OUTSIDE_LINK}>Open the source<span className="sr-only"> {name}, in a new tab</span></a> : null}
    </article>
  );
}
