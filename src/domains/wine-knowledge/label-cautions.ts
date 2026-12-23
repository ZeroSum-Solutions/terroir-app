import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { EXACT, firmKind, matchName, type NameIndex } from "./name-match";
import type { NameTerm } from "./parse-query";
import { listWords } from "./plain-words";
import type { CitedReason } from "./weigh-wine";

/** A year or a size in words. */
export const firmWords = (term: NameTerm) =>
  "nonVintage" in term.target ? "non-vintage" : "volumeMl" in term.target ? `${term.target.volumeMl} ml` : term.said[0];

/** What the label itself holds against the vintage or size in a request. It rests on no recorded fact, so it cites none. */
export function labelCautions(wine: AdviceCandidate, index: NameIndex, firm: readonly NameTerm[]): CitedReason[] {
  const label = (text: string): CitedReason => ({ basis: "label", text, assertionIds: [], sources: [] });
  const is = {
    vintage: wine.vintageYear !== null ? `This wine is ${wine.vintageYear}.` : wine.vintageKind === "non_vintage" ? "This wine is non-vintage." : "The vintage of this wine is not known.",
    size: `This bottle is ${wine.volumeMl} ml.`,
  };
  return (["vintage", "size"] as const).flatMap(kind => {
    const ofKind = firm.filter(t => firmKind(t.target) === kind);
    const has = (t: NameTerm) => matchName(index, t.target) === EXACT;
    const wanted = ofKind.filter(t => !t.ruledOut), refused = ofKind.filter(t => t.ruledOut && has(t));
    return [
      ...wanted.length && !wanted.some(has) ? [label(`Asked for ${listWords(wanted.map(firmWords), "or")}. ${is[kind]}`)] : [],
      ...refused.length ? [label(`Asked to avoid ${listWords(refused.map(firmWords), "or")}. ${is[kind]}`)] : [],
    ];
  });
}
