"use client";

import Link from "next/link";
import { useId, useRef } from "react";

import { guarded } from "@/lib/pilot/guarded-link";
import { ReportButton } from "../safety/report-button";
import { CARD } from "../setup/setup-api";
import type { PersonPanelProps } from "../shell/person-panels";
import { ListEnd } from "./list-end";
import { ReviewBody } from "./review-row";
import { useReviews } from "./use-reviews";
import { goOnAtRow } from "./wine-reviews";

/** This person's reviews that the reader may see. Nothing when there are none. */
export function PersonPanel({ memberId, accountId }: PersonPanelProps) {
  const id = useId(), rows = useRef<HTMLUListElement>(null);
  const list = useReviews({ view: "person", memberId }, accountId);
  const { body } = list;
  if (!list.isShown || (list.problem === null && !body?.rows.length)) return null;
  return (
    <section aria-labelledby={id} className={`${CARD} grid justify-items-start gap-md`}>
      <h2 id={id} className="font-serif text-heading-sm font-bold">Reviews</h2>
      <ul ref={rows} className="w-full empty:hidden">
        {body?.rows.map((review) => {
          const { wine } = review, href = wine && `/pilot/wines?id=${wine.wineId}${wine.editionId === null ? "" : `&edition=${wine.editionId}`}`;
          return (
            <li key={review.reviewId} tabIndex={-1} className="grid justify-items-start gap-xs border-t border-rule py-md outline-none">
              {wine && href ? <Link href={href} onClick={guarded(href)} className="inline-flex min-h-11 items-center text-control font-medium underline underline-offset-4 wrap-anywhere focus-ring"><span dir="auto">{wine.producer} {wine.name}</span></Link>
                : <p className="text-control text-ink-soft">A wine that isn&apos;t shown any more</p>}
              <ReviewBody review={review} withVintage />
              {review.own === null ? <ReportButton item={{ kind: "wine_review", id: review.reviewId }} accountId={accountId} /> : null}
            </li>
          );
        })}
      </ul>
      <ListEnd list={list} hasMore={body !== null && body.next !== null} words="Show more reviews" onMore={() => goOnAtRow(rows.current, body?.rows.length ?? 0)} />
    </section>
  );
}
