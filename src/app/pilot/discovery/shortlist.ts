import { adviceLabelBinding, type AdviceCandidate, type AdviceRequest, type AdviceScope } from "@/domains/pilot/advice/contract";
import { evidenceStatus } from "@/domains/pilot/advice/evaluate";

export const SHORTLIST_LIMIT = 8;
export type EvidenceFilter = "all" | ReturnType<typeof evidenceStatus>;
const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export function availableCandidates(candidates: AdviceCandidate[]): AdviceCandidate[] {
  return candidates.filter(c => c.sealedPackages > 0 || c.openBottles > 0)
    .sort((a, b) => a.producerName.localeCompare(b.producerName) || a.wineName.localeCompare(b.wineName) || a.packageId.localeCompare(b.packageId));
}
export function searchCandidates(candidates: AdviceCandidate[], query: string, filter: EvidenceFilter, task: AdviceRequest["task"]): AdviceCandidate[] {
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
  return availableCandidates(candidates).filter(c => {
    const text = normalize([c.producerName, c.wineName, c.vintageYear ?? c.vintageKind, c.volumeMl, c.packageId,
      ...c.evidence.flatMap(e => [...e.facts.grapes, e.facts.style, e.facts.sweetness, e.facts.body].filter(Boolean))].join(" "));
    return terms.every(term => text.includes(term)) && (filter === "all" || evidenceStatus(c, task) === filter);
  });
}
/** Selection order is shared by the consent preview and exact request context. */
export function selectedCandidates(candidates: AdviceCandidate[], ids: readonly string[]): AdviceCandidate[] | null {
  if (ids.length > SHORTLIST_LIMIT || new Set(ids).size !== ids.length) return null;
  const stock = availableCandidates(candidates);
  const selected: AdviceCandidate[] = [];
  for (const id of ids) {
    const candidate = stock.find(c => c.packageId === id);
    if (!candidate) return null;
    selected.push(candidate);
  }
  return selected;
}
export function shortlistContext(candidates: AdviceCandidate[]): AdviceRequest["context"] {
  return candidates.map(c => ({ packageId: c.packageId, assertionIds: c.evidence.map(e => e.assertionId), labelBinding: adviceLabelBinding(c) }));
}
/** In-memory binding only: changing any disclosed input/fact requires consent again. */
export function consentBinding(scope: AdviceScope, task: AdviceRequest["task"], query: string, candidates: AdviceCandidate[]): string {
  return JSON.stringify({ scope, task, query, wines: candidates.map(c => ({
    packageId: c.packageId, producerName: c.producerName, wineName: c.wineName,
    vintageKind: c.vintageKind, vintageYear: c.vintageYear, volumeMl: c.volumeMl,
    evidence: c.evidence.map(e => ({ assertionId: e.assertionId, sourceKind: e.sourceKind, observedAt: e.observedAt, facts: e.facts })),
  })) });
}
