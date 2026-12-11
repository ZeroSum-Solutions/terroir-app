import type { TypeSafeJevClient } from "@/adapters/llm/typesafe-jev";
import { evaluateWineDecision, type WineDecisionInput } from "@/domains/wine-decisions/decision";
import { adviceRequestSchema, adviceResultSchema, adviceLabelBinding, type AdviceCandidate, type AdviceRequest } from "./contract";
/** All facts remain assertions; contradictory retained sources never silently overwrite one another. */
export function evidenceStatus(candidate: AdviceCandidate, task: AdviceRequest["task"]): "ready" | "missing_evidence" | "conflicting_evidence" {
  const values = new Map<string, Set<string>>();
  for (const evidence of candidate.evidence) for (const [key, value] of Object.entries(evidence.facts)) {
    if (value === null || Array.isArray(value) && value.length === 0) continue;
    const normalized = Array.isArray(value) ? [...value].map(g => g.toLowerCase()).sort().join(",") : value;
    const set = values.get(key) ?? new Set<string>(); set.add(normalized); values.set(key, set);
  }
  if ([...values.values()].some(set => set.size > 1)) return "conflicting_evidence";
  return (task === "pairing" ? ["style", "sweetness", "body"] : ["style", "body"]).every(key => values.has(key)) ? "ready" : "missing_evidence";
}
/** No SQL, scopes, counts, locations, photos, costs, bearer or source-ref text reach the model. */
export function decisionInput(request: AdviceRequest, candidates: AdviceCandidate[]): WineDecisionInput {
  return { task: request.task, disclosure: "private", query: request.query,
    candidates: candidates.map((c, i) => ({ id: `wine_${i}`, description: `${c.producerName} / ${c.wineName} / ${c.vintageYear ?? c.vintageKind} / ${c.volumeMl} ml`.slice(0, 1000) })),
    evidence: candidates.map((c, i) => ({ key: `wine_${i}_traits`, sourceId: `owner_sources_${i}`, value: JSON.stringify(c.evidence.map(e => ({ sourceKind: e.sourceKind, observedAt: e.observedAt, facts: e.facts }))) })) };
}
export async function evaluateStockAdvice(client: TypeSafeJevClient, value: AdviceRequest, stock: AdviceCandidate[], now = new Date().toISOString()) {
  const request = adviceRequestSchema.parse(value);
  const candidates = request.context.map(c => stock.find(s=>s.packageId===c.packageId && (s.sealedPackages>0||s.openBottles>0))).filter((c):c is AdviceCandidate=>c!==undefined);
  const base = { scope: request.scope, requestId: request.requestId, canonicalRequest: JSON.stringify(request), checkedAt: now, packageId: null, confidence: null, candidatePackageIds: candidates.map(c => c.packageId), seller: "unavailable" as const };
  if(candidates.length!==request.context.length || candidates.some(c=>request.context.find(r=>r.packageId===c.packageId)?.labelBinding!==adviceLabelBinding(c) || JSON.stringify([...c.evidence.map(e=>e.assertionId)].sort())!==JSON.stringify([...request.context.find(r=>r.packageId===c.packageId)!.assertionIds].sort())))return adviceResultSchema.parse({...base,status:"manual_review",reason:"context_changed"});
  const statuses = candidates.map(c => evidenceStatus(c, request.task));
  if (!candidates.length || statuses.some(s => s !== "ready")) return adviceResultSchema.parse({ ...base, status: "manual_review", reason: statuses.includes("conflicting_evidence") ? "conflicting_evidence" : "missing_evidence" });
  const decision = await evaluateWineDecision(client, decisionInput(request, candidates), { allowPrivateContext: true });
  if (decision.status !== "recommendation") return adviceResultSchema.parse({ ...base, status: decision.status, reason: decision.reason });
  const index = candidates.findIndex((_candidate, i) => decision.candidateId === `wine_${i}`);
  if (index < 0) return adviceResultSchema.parse({ ...base, status: "unavailable", reason: "candidate_mismatch" });
  return adviceResultSchema.parse({ ...base, status: "recommendation", reason: "provisional_thresholds", packageId: candidates[index].packageId, confidence: decision.confidence });
}
