import { adviceLabelBinding, type AdviceCandidate, type AdviceRequest, type AdviceScope } from "@/domains/pilot/advice/contract";
import { ADVICE_RECORD_LIMIT } from "@/domains/pilot/advice/limits";
import { evidenceStatus } from "@/domains/pilot/advice/evaluate";
import { byName, findWines, inStock, type WineSearch } from "@/domains/wine-knowledge/find-wines";

export const SHORTLIST_LIMIT = 8;
/** A request for advice names every fact recorded about a wine. Past this many it can't, and none is left out quietly. */
export const hasTooManyFacts = (c: AdviceCandidate) => c.evidence.length > ADVICE_RECORD_LIMIT;
export type EvidenceFilter = "all" | ReturnType<typeof evidenceStatus>;
export function availableCandidates(candidates: AdviceCandidate[]): AdviceCandidate[] {
  return candidates.filter(inStock).sort(byName);
}
export type StockSearch = { visible: AdviceCandidate[]; /** The closest wines when none has the vintage or size asked for. */ nearest: AdviceCandidate[]; /** How many wines match the search when the wine facts filter leaves none of them on screen. */ hidden: number; /** Null while the search box is empty. */ search: WineSearch | null };
/** Searches an already-sorted in-stock candidate list without re-sorting on every query or UI update. */
export function searchPreparedStock(stock: readonly AdviceCandidate[], query: string, filter: EvidenceFilter, task: AdviceRequest["task"]): StockSearch {
  const shown = filter === "all" ? [...stock] : stock.filter(c => evidenceStatus(c, task) === filter);
  if (!query.trim()) return { visible: shown, nearest: [], hidden: 0, search: null };
  // The request is read against every wine in stock, since it is answered with words such as "no label in stock".
  const all = findWines(stock, query);
  const byId = new Map(shown.map(c => [c.packageId, c]));
  const kept = <T extends { packageId: string }>(rows: T[]) => rows.filter(r => byId.has(r.packageId));
  const search: WineSearch = { ...all, matches: kept(all.matches), leftOut: kept(all.leftOut), nearest: all.nearest && { ...all.nearest, matches: kept(all.nearest.matches) } };
  const wines = (matches: WineSearch["matches"]) => matches.flatMap(m => byId.get(m.packageId) ?? []);
  return { visible: wines(search.matches), nearest: wines(search.nearest?.matches ?? []), hidden: search.matches.length ? 0 : all.matches.length, search };
}
/** An empty search lists the stock A to Z. Otherwise the best match comes first, with its reasons. */
export function searchStock(candidates: AdviceCandidate[], query: string, filter: EvidenceFilter, task: AdviceRequest["task"]): StockSearch {
  return searchPreparedStock(availableCandidates(candidates), query, filter, task);
}
/** Looks up the chosen shortlist in O(k) from an indexed in-stock map. */
export function selectedFromStock(stockById: ReadonlyMap<string, AdviceCandidate>, ids: readonly string[]): AdviceCandidate[] | null {
  if (ids.length > SHORTLIST_LIMIT || new Set(ids).size !== ids.length) return null;
  const selected: AdviceCandidate[] = [];
  for (const id of ids) {
    const candidate = stockById.get(id);
    if (!candidate) return null;
    selected.push(candidate);
  }
  return selected;
}
/** Selection order is shared by the consent preview and exact request context. */
export function selectedCandidates(candidates: AdviceCandidate[], ids: readonly string[]): AdviceCandidate[] | null {
  if (ids.length > SHORTLIST_LIMIT || new Set(ids).size !== ids.length) return null;
  const byId = new Map<string, AdviceCandidate>();
  for (const c of candidates) if (inStock(c)) byId.set(c.packageId, c);
  return selectedFromStock(byId, ids);
}
export function shortlistContext(candidates: AdviceCandidate[]): AdviceRequest["context"] {
  return candidates.map(c => ({ packageId: c.packageId, assertionIds: c.evidence.map(e => e.assertionId), labelBinding: adviceLabelBinding(c) }));
}
/** In-memory binding only: changing any disclosed input/fact requires consent again. */
export function consentBinding(scope: AdviceScope, task: AdviceRequest["task"], query: string, candidates: AdviceCandidate[]): string {
  return JSON.stringify({ scope, task, query, wines: candidates.map(c => ({
    packageId: c.packageId, producerName: c.producerName, wineName: c.wineName,
    vintageKind: c.vintageKind, vintageYear: c.vintageYear, volumeMl: c.volumeMl, packageKind: c.packageKind ?? null,
    evidence: c.evidence.map(e => ({ assertionId: e.assertionId, sourceKind: e.sourceKind, observedAt: e.observedAt, facts: e.facts })),
  })) });
}
