import type { AdviceCandidate, AdviceExclusionReason, AdviceNoteReason } from "@/domains/pilot/advice/contract";
import type { EvidenceFilter } from "./shortlist";

/** Plain words for Discover. Kept apart from the views so every screen says the same thing. */
export const INPUT = "min-h-12 w-full rounded-[14px] border border-edge bg-surface px-sm py-xs text-base focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled disabled:cursor-not-allowed aria-invalid:border-risk-ink";

export function wineLabel(c: AdviceCandidate) {
  const vintage = c.vintageYear ?? (c.vintageKind === "non_vintage" ? "NV" : "vintage unknown");
  return `${c.producerName} · ${c.wineName} · ${vintage} · ${c.volumeMl} ml`;
}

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
  too_much_evidence: "The chosen wines have too many recorded facts to send.",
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
export const needsFacts = (reason: string) => ["missing_evidence", "conflicting_evidence", "too_much_evidence", "no_wine_ready"].includes(reason);
const EXCLUSIONS: Record<AdviceExclusionReason, string> = {
  missing_evidence: "it needs more recorded facts", conflicting_evidence: "its sources disagree", too_much_evidence: "it has too many recorded facts to send",
};
export const exclusionWords = (reason: AdviceExclusionReason) => EXCLUSIONS[reason];
const NOTES: Record<AdviceNoteReason, string> = { grapes_differ: "its sources list different grapes", sweetness_differs: "its sources disagree about sweetness" };
export const noteWords = (reason: AdviceNoteReason) => NOTES[reason];
export function reasonWords(reason: string) { return REASONS[reason] ?? "Advice couldn't be given for this request."; }

/** A saved ISO time as the value a datetime-local field shows, in this browser's time zone. */
export function toLocalInput(iso: string) {
  const t = Date.parse(iso);
  if (!iso || Number.isNaN(t)) return "";
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/** The field's local time as an ISO time with an offset, which the server requires. */
export function fromLocalInput(value: string) {
  const t = Date.parse(value);
  return value && !Number.isNaN(t) ? new Date(t).toISOString() : "";
}
