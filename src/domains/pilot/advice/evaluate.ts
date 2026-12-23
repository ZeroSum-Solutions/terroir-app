import type { TypeSafeJevClient } from "@/adapters/llm/typesafe-jev";
import { evaluateWineDecision, type WineDecisionInput } from "@/domains/wine-decisions/decision";
import {
  adviceRequestSchema, adviceResultSchema, adviceLabelBinding,
  type AdviceCandidate, type AdviceExclusionReason, type AdviceNoteReason, type AdviceRequest, type AdviceResult,
} from "./contract";

type Task = AdviceRequest["task"];
type FactField = keyof AdviceCandidate["evidence"][number]["facts"];
type NeededField = Exclude<FactField, "grapes">;

/** The facts each task weighs. Everything else is context and can never block a wine. */
const NEEDED: Record<Task, readonly NeededField[]> = {
  pairing: ["style", "sweetness", "body"],
  occasion: ["style", "body"],
};
/** The decision contract refuses a longer fact list, which would refuse every chosen wine with it. */
const MAX_TRAITS_LENGTH = 1000;

/** Each different value the wine's sources give for one fact. */
function recordedValues(candidate: AdviceCandidate, field: FactField): Set<string> {
  const values = new Set<string>();
  for (const { facts } of candidate.evidence) {
    const value = facts[field];
    if (value === null || Array.isArray(value) && value.length === 0) continue;
    values.add(Array.isArray(value) ? value.map(grape => grape.toLowerCase()).sort().join(",") : value);
  }
  return values;
}

/** All facts remain assertions; contradictory retained sources never silently overwrite one another. */
export function evidenceStatus(candidate: AdviceCandidate, task: Task): "ready" | "missing_evidence" | "conflicting_evidence" {
  const needed = NEEDED[task].map(field => recordedValues(candidate, field).size);
  if (needed.some(size => size > 1)) return "conflicting_evidence";
  return needed.every(size => size === 1) ? "ready" : "missing_evidence";
}

/** Differences worth telling the reader about that do not stop the wine being ranked. */
export function evidenceNotes(candidate: AdviceCandidate, task: Task): AdviceNoteReason[] {
  const notes: AdviceNoteReason[] = [];
  if (recordedValues(candidate, "grapes").size > 1) notes.push("grapes_differ");
  if (!NEEDED[task].includes("sweetness") && recordedValues(candidate, "sweetness").size > 1) notes.push("sweetness_differs");
  return notes;
}

/** The recorded facts that make a wine rankable for this task, so a choice can always be traced to them. */
export function supportingAssertionIds(candidate: AdviceCandidate, task: Task): string[] {
  return candidate.evidence.filter(({ facts }) => NEEDED[task].some(field => facts[field] !== null)).map(e => e.assertionId);
}

const traits = (candidate: AdviceCandidate) =>
  JSON.stringify(candidate.evidence.map(e => ({ sourceKind: e.sourceKind, observedAt: e.observedAt, facts: e.facts })));

function exclusionReason(candidate: AdviceCandidate, task: Task): AdviceExclusionReason | null {
  const status = evidenceStatus(candidate, task);
  if (status !== "ready") return status;
  return traits(candidate).length > MAX_TRAITS_LENGTH ? "too_much_evidence" : null;
}

/** No SQL, scopes, counts, locations, photos, costs, bearer or source-ref text reach the model. */
export function decisionInput(request: AdviceRequest, candidates: AdviceCandidate[]): WineDecisionInput {
  return {
    task: request.task, disclosure: "private", query: request.query,
    candidates: candidates.map((c, i) => ({ id: `wine_${i}`, description: `${c.producerName} / ${c.wineName} / ${c.vintageYear ?? c.vintageKind} / ${c.volumeMl} ml`.slice(0, 1000) })),
    evidence: candidates.map((c, i) => ({ key: `wine_${i}_traits`, sourceId: `owner_sources_${i}`, value: traits(c) })),
  };
}

/** The chosen wines exactly as they were previewed for consent, or null when any of them changed or left stock. */
function unchangedChoices(request: AdviceRequest, stock: AdviceCandidate[]): AdviceCandidate[] | null {
  const ids = (values: string[]) => JSON.stringify([...values].sort());
  const chosen: AdviceCandidate[] = [];
  for (const previewed of request.context) {
    const current = stock.find(s => s.packageId === previewed.packageId && (s.sealedPackages > 0 || s.openBottles > 0));
    if (!current || previewed.labelBinding !== adviceLabelBinding(current)
      || ids(current.evidence.map(e => e.assertionId)) !== ids(previewed.assertionIds)) return null;
    chosen.push(current);
  }
  return chosen;
}

/** Ranks the wines that have enough agreed facts and names every chosen wine it left out. */
export async function evaluateStockAdvice(client: TypeSafeJevClient, value: AdviceRequest, stock: AdviceCandidate[], now = new Date().toISOString()): Promise<AdviceResult> {
  const request = adviceRequestSchema.parse(value);
  const base = {
    scope: request.scope, requestId: request.requestId, canonicalRequest: JSON.stringify(request), checkedAt: now,
    packageId: null, confidence: null, candidatePackageIds: [] as string[], excluded: [] as AdviceResult["excluded"],
    notes: [] as AdviceResult["notes"], supportingAssertionIds: [] as string[], seller: "unavailable" as const,
  };
  const chosen = unchangedChoices(request, stock);
  if (!chosen) return adviceResultSchema.parse({ ...base, status: "manual_review", reason: "context_changed" });

  const ready: AdviceCandidate[] = [];
  for (const wine of chosen) {
    const reason = exclusionReason(wine, request.task);
    if (reason) base.excluded.push({ packageId: wine.packageId, reason });
    else ready.push(wine);
  }
  base.candidatePackageIds = ready.map(c => c.packageId);
  base.notes = ready.flatMap(c => evidenceNotes(c, request.task).map(reason => ({ packageId: c.packageId, reason })));
  if (!ready.length) {
    const reasons = new Set(base.excluded.map(e => e.reason));
    const reason = reasons.size === 0 ? "no_wines_chosen" : reasons.size === 1 ? [...reasons][0] : "no_wine_ready";
    return adviceResultSchema.parse({ ...base, status: "manual_review", reason });
  }

  const decision = await evaluateWineDecision(client, decisionInput(request, ready), { allowPrivateContext: true });
  if (decision.status !== "recommendation") return adviceResultSchema.parse({ ...base, status: decision.status, reason: decision.reason });
  const winner = ready.find((_wine, i) => decision.candidateId === `wine_${i}`);
  if (!winner) return adviceResultSchema.parse({ ...base, status: "unavailable", reason: "candidate_mismatch" });
  return adviceResultSchema.parse({
    ...base, status: "recommendation", reason: "provisional_thresholds", packageId: winner.packageId,
    confidence: decision.confidence, supportingAssertionIds: supportingAssertionIds(winner, request.task),
  });
}
