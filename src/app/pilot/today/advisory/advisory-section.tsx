"use client";
import { PressButton } from "@/components/terroir-ui/press-button";
import { BRIEF_KINDS, type BriefCard, type BriefKind } from "@/domains/agents/brief/contract";
import { scopeQuery, type VenueSelection } from "../today-api";
import { GuardedLink } from "../today-summary";
import { venueTimeInSentence } from "../venue-time";
import type { BriefState } from "./use-brief";

const FAILED: Record<BriefKind, string> = {
  variance: "Count differences can't be checked right now.",
  open_too_long: "How long bottles have been open can't be checked right now.",
  count_overdue: "The date of the last count can't be checked right now.",
};

/** Said once and without "Check again": only another count changes it. */
const INCONCLUSIVE = "Counts can't be compared with the records yet, so differences aren't known.";

/** Beside a card or on its own: the wines that were compared say nothing about these. */
const notComparedText = (count: number) => (count === 1
  ? "1 wine couldn't be compared with the records, so any difference in it isn't known."
  : `${count} wines couldn't be compared with the records, so any differences in them aren't known.`);

const LEFT_OUT = {
  wines: "The comparison couldn't look back far enough, so some wines may be missing from it.",
  delivery: "At least one wine had a delivery after its last count. That delivery isn't part of its comparison.",
} as const;

/**
 * Advice, directly below what is waiting and never counted among the decisions. A card has no confirm button: it links
 * to the screen where a person can act. A source that failed says so in its own line, so its
 * silence is never read as good news.
 */
export function AdvisorySection({ state, scope, onRetry }: { state: BriefState; scope: VenueSelection; onRetry: () => void }) {
  if (state.kind === "checking") return null;
  const cards = state.kind === "loaded" ? state.brief.cards : [];
  const failed = state.kind === "loaded"
    ? BRIEF_KINDS.filter((kind) => state.brief.sources[kind] === "unavailable").map((kind) => FAILED[kind])
    : ["Suggestions can't load right now. Your decisions are unaffected."];
  const inconclusive = state.kind === "loaded" && state.brief.sources.variance === "inconclusive";
  const notCompared = state.kind === "loaded" ? state.brief.winesNotCompared : undefined;
  const leftOut = state.kind === "loaded" ? state.brief.comparisonLeftOut ?? [] : [];
  if (cards.length === 0 && failed.length === 0 && !inconclusive && notCompared === undefined && leftOut.length === 0) return null;
  return (
    <section aria-labelledby="today-advisory-heading" className="flex min-w-0 flex-col gap-md">
      <h2 id="today-advisory-heading" className="font-serif text-subheading text-ink">Worth a look</h2>
      {cards.map((card) => <AdvisoryCard key={card.key} card={card} scope={scope} />)}
      {failed.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-sm rounded-card border border-rule bg-surface p-md shadow-card sm:px-lg">
          <div className="flex min-w-0 flex-col gap-2xs">
            {failed.map((text) => <p key={text} className="text-body-sm text-ink-soft">{text}</p>)}
          </div>
          <PressButton size="sm" onClick={onRetry}>Check again</PressButton>
        </div>
      ) : null}
      {inconclusive ? <p className="text-body-sm text-ink-soft">{INCONCLUSIVE}</p> : null}
      {notCompared === undefined ? null : <p className="text-body-sm text-ink-soft">{notComparedText(notCompared)}</p>}
      {leftOut.map((what) => <p key={what} className="text-body-sm text-ink-soft">{LEFT_OUT[what]}</p>)}
    </section>
  );
}

function AdvisoryCard({ card, scope }: { card: BriefCard; scope: VenueSelection }) {
  const headingId = `advisory-${card.kind}`;
  return (
    <article aria-labelledby={headingId} data-advisory-key={card.key} className="flex min-w-0 flex-col gap-sm rounded-card border border-rule bg-surface p-md shadow-card sm:p-lg">
      <h3 id={headingId} className="text-body-lg font-medium text-ink">{card.title}</h3>
      <p className="text-body-sm text-ink-soft">{card.detail}</p>
      <ul className="flex min-w-0 flex-col divide-y divide-rule border-y border-rule">
        {card.evidence.map((item) => (
          <li key={item.subjectId} className="flex min-w-0 flex-col gap-2xs py-sm">
            <span className="break-words text-body-sm font-medium text-ink">{item.label}</span>
            <span className="break-words text-body-sm text-ink-soft">{item.detail}</span>
            <time dateTime={item.at.time} className="text-body-sm text-ink-soft">
              {item.at.label} {venueTimeInSentence(item.at.time) ?? "at an unknown time"}
            </time>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-sm">
        <p className="text-body-sm text-ink-soft">
          Measured <time dateTime={card.observedAt}>{venueTimeInSentence(card.observedAt)}</time>
        </p>
        <GuardedLink href={`${card.action.path}${scopeQuery(scope)}`}>{card.action.label}</GuardedLink>
      </div>
    </article>
  );
}
