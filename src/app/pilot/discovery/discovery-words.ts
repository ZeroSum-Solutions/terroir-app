import { sizeWords, type AdviceCandidate, type AdviceExclusionReason, type AdviceNoteReason } from "@/domains/pilot/advice/contract";
import { ADVICE_RECORD_LIMIT } from "@/domains/pilot/advice/limits";
import { readInstant, repeatedHour, type localTimeProblem } from "@/lib/pilot/local-datetime";
import { venueTimeInSentence } from "../today/venue-time";
import type { EvidenceFilter } from "./shortlist";

/** Plain words for Discover. Kept apart from the views so every screen says the same thing. */
export const INPUT = "min-h-12 w-full rounded-[14px] border border-edge bg-surface px-sm py-xs text-base focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled disabled:cursor-not-allowed aria-invalid:border-risk-ink";

/** A disclosure line with a full-size target. */
export const SUMMARY = "min-h-11 cursor-pointer rounded-sm py-xs font-medium focus-ring";
/** A problem: words on pink, with the way out beside them. */
export const PROBLEM = "rounded-card bg-risk-wash p-md text-risk-ink";

export function wineLabel(c: AdviceCandidate) {
  const vintage = c.vintageYear ?? (c.vintageKind === "non_vintage" ? "NV" : "vintage unknown");
  return `${c.producerName} · ${c.wineName} · ${vintage} · ${sizeWords(c)}`;
}

/** Why a wine with a very long record can't be asked about. */
export const tooManyFactsWords = (c: AdviceCandidate) => `${wineLabel(c)} has ${c.evidence.length} records of wine facts. Advice takes up to ${ADVICE_RECORD_LIMIT} for one wine, so it can’t be asked about.`;

export function plural(n: number, one: string, many: string) { return `${n} ${n === 1 ? one : many}`; }

const SOURCE_KINDS: Record<string, string> = { owner_label: "Label", owner_tasting: "Team tasting", producer_document: "Producer document" };
export function sourceKindLabel(kind: string) { return SOURCE_KINDS[kind] ?? "Source"; }

export function factsLine(facts: { grapes: string[]; style: string | null; sweetness: string | null; body: string | null }) {
  const words = [...facts.grapes, facts.style && styleWord(facts.style), facts.sweetness?.replaceAll("_", "-"), facts.body && `${facts.body} body`].filter(Boolean);
  return words.length ? words.join(" · ") : "No facts given";
}
function styleWord(style: string) { return style === "rose" ? "rosé" : style; }

export const FILTER_OPTIONS: ReadonlyArray<readonly [EvidenceFilter, string]> = [
  ["all", "All wines"],
  ["ready", "Enough facts for advice"],
  ["missing_evidence", "Facts missing"],
  ["conflicting_evidence", "Sources disagree"],
];

export function evidenceWords(status: "ready" | "missing_evidence" | "conflicting_evidence") {
  return status === "ready" ? "enough for advice" : status === "missing_evidence" ? "missing" : "sources disagree";
}

const REASONS: Record<string, string> = {
  missing_evidence: "The chosen wines need more recorded facts.",
  conflicting_evidence: "Sources disagree about the chosen wines.",
  no_wine_ready: "None of the chosen wines has enough agreed facts.",
  no_wines_chosen: "No wine was chosen.",
  provisional_thresholds: "This is an early estimate.",
  missing_token: "The advice service isn't signed in, so no wine was ranked.",
  private_context_denied: "Sharing these wines wasn't allowed, so no wine was ranked.",
  request_too_large: "The request was too long to send.",
  context_changed: "Stock changed while advice was being checked.",
  candidate_mismatch: "The answer didn't match the chosen wines.",
  item_unavailable: "A chosen wine is no longer in stock.",
  network: "The advice service didn't answer.",
  deadline: "The advice service didn't answer in time.",
  caller_aborted: "The request was stopped before an answer came.",
};
/** Reasons that more or agreed facts would fix. */
export const needsFacts = (reason: string) => ["missing_evidence", "conflicting_evidence", "no_wine_ready"].includes(reason);
const EXCLUSIONS: Record<AdviceExclusionReason, string> = {
  missing_evidence: "it needs more recorded facts", conflicting_evidence: "its sources disagree",
};
export const exclusionWords = (reason: AdviceExclusionReason) => EXCLUSIONS[reason];
const NOTES: Record<AdviceNoteReason, string> = { grapes_differ: "its sources list different grapes", sweetness_differs: "its sources disagree about sweetness" };
export const noteWords = (reason: AdviceNoteReason) => NOTES[reason];
export function reasonWords(reason: string) { return REASONS[reason] ?? "Advice couldn't be given for this request."; }

/** A noted time in words. A time the clocks showed twice also says which of the two it was. Null when it can't be read. */
export function notedWords(iso: string): string | null {
  const words = venueTimeInSentence(iso), hour = words && repeatedHour(iso);
  return hour ? `${words}, ${readInstant(iso) === readInstant(hour.after) ? "after" : "before"} the clocks went back` : words;
}

/** Why a noted time can't be used yet: the clocks changed around it, so it is not one moment. */
export const notedTimeProblem = (problem: NonNullable<ReturnType<typeof localTimeProblem>>) => problem === "repeated"
  ? "The clocks went back at this time, so it happened twice. Choose whether you noted it before or after."
  : problem === "skipped" ? "The clocks went forward past this time, so it never happened. Choose another time."
  : "This device’s time zone changed before this time was settled. Choose the date and time again.";
