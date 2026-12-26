"use client";

import { useRef, useState, type ComponentType } from "react";

import type { Total } from "@/domains/pilot/reviews/port";
import { vintageWords, type NamedWine } from "@/domains/pilot/wines/port";

import { useSettledPress } from "../safety/settled-press";
import type { WinePanelProps } from "../shell/wine-panels";
import { DeleteReview } from "./delete-review";
import { MyReview, WayIn } from "./my-review";
import { draftOf, dropDraft, keptDraft, type Draft, type ShownReview } from "./review-drafts";
import { ReviewForm } from "./review-form";
import { PagedRows, PanelSection, ReviewRow } from "./review-list";
import { focusIsFree } from "./review-parts";
import { Statements } from "./statements";
import { aboutWords, averageWords, totalWords } from "./review-words";
import { useReviewPages, type ReviewPages } from "./use-review-pages";
import { UNKNOWN } from "./reviews-api";

/**
 * What stands in place of the reader's own review: the form, or the question whether to delete it. Each keeps its own vintage,
 * whatever the page shows by then. `kept`: they were asked, and kept it.
 */
type Doing =
  | { kind: "write"; wine: NamedWine; saved: ShownReview | null; draft: Draft; moved: boolean }
  | { kind: "delete"; wine: NamedWine; reviewId: string } | { kind: "kept"; reviewId: string };

/** Ratings and notes on this wine: the averages, the reader's own review, everybody else's, and what outside sources said. */
export const WinePanel: ComponentType<WinePanelProps> = ({ wineId, editionId, accountId }) => {
  const list = useReviewPages<"wine">({ view: "wine", wine: wineId, ...(editionId === null ? {} : { edition: editionId }) }, accountId);
  const [doing, setDoing] = useState<Doing | null>(null);
  const [said, setSaid] = useState("");
  const [shown, setShown] = useState(editionId);
  const panel = useRef<HTMLDivElement>(null), place = useRef<HTMLDivElement>(null);
  const { page, problem } = list;
  // The question comes where "Delete" was, so the second half of a double tap must not answer it.
  const settledPress = useSettledPress(doing?.kind ?? "");
  // What was said about one vintage doesn't stay above the next one.
  if (shown !== editionId) {
    setShown(editionId);
    setSaid("");
    if (doing?.kind === "kept") setDoing(null);
  }

  // Not built yet, no age answer yet, or no such page now: the page itself says so, or nothing has to be said.
  if (page === null && (doing === null || doing.kind === "kept") && problem && problem.refused.code !== UNKNOWN) return null;

  /** Takes the form or the question away. `words` say what was changed. Without them nothing was, unless `isUnsure`. */
  function finish(words = "", isUnsure = false) {
    const heading = panel.current?.querySelector("h2");
    // The answer can come late. Whoever went on to something else stays there.
    if (focusIsFree(place.current)) {
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView?.({ block: "nearest" });
    }
    setDoing(null);
    setSaid(words);
    list.renew(isUnsure || words !== "");
  }
  function keep(reviewId: string, isUnsure: boolean) {
    // The buttons of the review come back only when it surely stands, on the page that shows it.
    if (isUnsure || mine?.reviewId !== reviewId) finish("", isUnsure);
    else setDoing({ kind: "kept", reviewId });
  }
  function write(wine: NamedWine, saved: ShownReview | null) {
    setSaid("");
    setDoing({ kind: "write", wine, saved, draft: draftOf(saved), moved: false, ...keptDraft(accountId ?? "", wine, saved) });
  }
  function ask(wine: NamedWine, reviewId: string) {
    setSaid("");
    setDoing({ kind: "delete", wine, reviewId });
  }

  const mine = page?.mine ?? null, saved = mine?.state === "shown" ? mine : null;
  // The reader's own review of this vintage stands above the list, with its buttons. After a change none of theirs is sure to be so.
  const others: ReviewPages<"wine"> = { ...list, rows: list.rows.filter((row) => row.reviewId !== mine?.reviewId && !(list.isOutdated && row.isMine)) };
  return (
    <div ref={panel} onClickCapture={settledPress} className="grid gap-md">
      <PanelSection title="Reviews" status={[said, problem === null && (page === null || list.isOutdated) ? "Loading…" : ""].filter(Boolean).join(" ")}>
        {page ? <Totals wine={page.wine} totals={page.totals} /> : null}
        {doing && doing.kind !== "kept" ? (
          <div ref={place} className="mt-md border-t border-rule pt-md">
            {doing.kind === "write" ? (
              <ReviewForm
                key={doing.wine.editionId ?? ""} {...doing} accountId={accountId ?? ""}
                onSaved={() => finish(`Your review ${aboutWords(doing.wine)} is saved.`)} onClose={() => finish()}
              />
            ) : (
              <DeleteReview
                wine={doing.wine} reviewId={doing.reviewId} accountId={accountId ?? ""} onKeep={(isUnsure) => keep(doing.reviewId, isUnsure)}
                onDeleted={() => { dropDraft(accountId ?? "", doing.wine); finish(`Your review ${aboutWords(doing.wine)} is deleted.`); }}
              />
            )}
          </div>
        ) : page === null || list.isOutdated ? null : page.accountId === null ? <WayIn signedIn={accountId !== null} /> : (
          <MyReview
            wine={page.wine} mine={mine} drafted={keptDraft(page.accountId, page.wine, saved) !== null} kept={doing !== null && doing.reviewId === mine?.reviewId}
            onWrite={() => write(page.wine, saved)} onDelete={() => { if (mine) ask(page.wine, mine.reviewId); }}
          />
        )}
        <PagedRows list={others} rowKey={(row) => row.reviewId} older="Show earlier reviews" empty={mine ? "No other reviews to show." : "No reviews to show yet."}>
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
