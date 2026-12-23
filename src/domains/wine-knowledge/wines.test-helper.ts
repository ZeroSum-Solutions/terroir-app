import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { findWines, type WineSearch } from "./find-wines";

export type Facts = AdviceCandidate["evidence"][number]["facts"];
const uuid = (n: number, group: string) => `00000000-0000-${group}000-8000-${String(n).padStart(12, "0")}`;
/** A wine in stock. Each argument after the label is one source's facts. */
export function wine(n: number, label: Partial<AdviceCandidate>, ...facts: Partial<Facts>[]): AdviceCandidate {
  const packageId = uuid(n, "4");
  return {
    packageId, producerName: "Domaine Test", wineName: `Wine ${n}`, vintageKind: "year", vintageYear: 2020, volumeMl: 750,
    sealedPackages: 6, openBottles: 0, ...label,
    evidence: facts.map((f, i) => ({
      assertionId: uuid(n * 100 + i, "5"), packageId, sourceKind: "owner_tasting", sourceRef: `Menu page ${n}.${i + 1}`,
      observedAt: `2026-11-0${i + 1}T00:00:00.000Z`, recordedAt: `2026-11-0${i + 1}T00:00:00.000Z`,
      facts: { grapes: [], style: null, sweetness: null, body: null, ...f },
    })),
  };
}
/** The names of the wines suggested for a request, best first. */
export const namesFor = (query: string, wines: readonly AdviceCandidate[]) => named(findWines(wines, query), wines);
export const named = (search: WineSearch, wines: readonly AdviceCandidate[]) =>
  search.matches.map(m => wines.find(w => w.packageId === m.packageId)!.wineName);
/** Why each wine was left out, by name. */
export const leftOut = (search: WineSearch, wines: readonly AdviceCandidate[]) =>
  Object.fromEntries(search.leftOut.map(l => [wines.find(w => w.packageId === l.packageId)!.wineName, l.reason]));
