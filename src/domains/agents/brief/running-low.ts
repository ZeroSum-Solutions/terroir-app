import { hashCanonicalPayload } from "@/domains/pilot/receiving/canonical-json";
import { sealedWords, type PackageKind } from "@/domains/pilot/stock-levels/contract";
import { BRIEF_EVIDENCE_LIMIT, type BriefCard } from "./contract";
import { byText, keyOf, plural } from "./rules";

export type RunningLowInput = {
  venueId: string;
  observedAt: string;
  /** Every wine that has a level, also one with no stock at all. `onHand` is null when its stock is not known. */
  wines: readonly { packageId: string; label: string; packageKind: PackageKind; minPackages: number; levelVersion: number; onHand: number | null }[];
};

/**
 * Wines with fewer sealed packages than the level someone set. Advice only: it names the shortfall and never a
 * supplier, a cost or an order. When nothing is known to be short but some stock is unknown, the answer is
 * "inconclusive", so silence never reads as "enough".
 */
export function runningLowCard(input: RunningLowInput): BriefCard | "inconclusive" | null {
  const notKnown = input.wines.filter((wine) => wine.onHand === null).sort((a, b) => byText(a.packageId, b.packageId));
  const unknown = notKnown.length;
  const short = input.wines
    .flatMap((wine) => (wine.onHand !== null && wine.onHand < wine.minPackages ? [{ ...wine, onHand: wine.onHand, short: wine.minPackages - wine.onHand }] : []))
    .sort((a, b) => b.short - a.short || byText(a.packageId, b.packageId));
  if (short.length === 0) return unknown > 0 ? "inconclusive" : null;
  const rest = short.length - BRIEF_EVIDENCE_LIMIT;
  return {
    // Every short wine is in the key, also the ones the card has no room for, and every wine whose stock is not known.
    key: keyOf("running_low", input.venueId, hashCanonicalPayload({
      short: short.map((wine) => [wine.packageId, wine.levelVersion, wine.onHand]), unknown: notKnown.map((wine) => [wine.packageId, wine.levelVersion]) })),
    kind: "running_low",
    title: `${plural(short.length, "wine is", "wines are")} below the number you keep`,
    detail: ["Only sealed stock counts. Nothing is ordered for you.",
      ...(rest > 0 ? [`Showing the ${BRIEF_EVIDENCE_LIMIT} most short, and ${rest.toLocaleString("en-US")} more ${rest === 1 ? "is" : "are"} below.`] : []),
      ...(unknown > 0 ? [`Stock isn't known for ${plural(unknown, "other wine", "other wines")} you keep.`] : [])].join(" "),
    evidence: short.slice(0, BRIEF_EVIDENCE_LIMIT).map((wine) => ({
      subjectId: wine.packageId,
      label: wine.label,
      detail: `${sealedWords(wine.onHand, wine.packageKind)} left, you keep at least ${wine.minPackages.toLocaleString("en-US")} · ${wine.short.toLocaleString("en-US")} short`,
      at: { label: "Checked" as const, time: input.observedAt },
    })),
    observedAt: input.observedAt,
    action: { label: "Open Service", path: "/pilot/service" },
  };
}
