"use client";

import type { ComponentType } from "react";

import type { PersonPanelProps } from "../shell/person-panels";
import { PagedRows, PanelSection, ReviewRow } from "./review-list";
import { UNKNOWN } from "./reviews-api";
import { useReviewPages } from "./use-review-pages";

/** What this person wrote about wines, as far as this reader may see it. */
export const PersonPanel: ComponentType<PersonPanelProps> = ({ memberId, isMe, accountId }) => {
  const list = useReviewPages<"person">({ view: "person", member: memberId }, accountId);
  const { page, problem } = list;
  if (page === null && problem && problem.refused.code !== UNKNOWN) return null;
  return (
    <PanelSection title={isMe ? "Your reviews" : "Reviews"} status={page === null && problem === null ? "Loading…" : ""}>
      <PagedRows list={list} rowKey={(row) => row.reviewId} older="Show earlier reviews" empty={isMe ? "There are no reviews to show. Open a wine to write one." : "There are no reviews to show."}>
        {(row) => <ReviewRow review={row} names="wine" reader={page?.accountId ?? null} />}
      </PagedRows>
    </PanelSection>
  );
};
