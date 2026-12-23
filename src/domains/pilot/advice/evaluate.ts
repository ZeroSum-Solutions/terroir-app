import type { TypeSafeJevClient } from "@/adapters/llm/typesafe-jev";
import { agreedGrapes } from "@/domains/wine-knowledge/recorded-facts";
import { evaluateWineDecision, type WineDecisionInput } from "@/domains/wine-decisions/decision";
import {
  adviceRequestSchema, adviceResultSchema, adviceLabelBinding, sizeWords,
  type AdviceCandidate, type AdviceNoteReason, type AdviceRequest, type AdviceResult,
} from "./contract";

type Task = AdviceRequest["task"];
type NeededField = Exclude<keyof AdviceCandidate["evidence"][number]["facts"], "grapes">;

/** The facts each task weighs. Everything else is context and can never block a wine. */
const NEEDED: Record<Task, readonly NeededField[]> = {
  pairing: ["style", "sweetness", "body"],
  occasion: ["style", "body"],
};
/** The decision contract refuses a longer fact list, which would refuse every chosen wine with it. */
const MAX_TRAITS_LENGTH = 1000;

/** Each different value the wine's sources give for one fact. */
const recordedValues = (candidate: AdviceCandidate, field: NeededField) =>
  new Set(candidate.evidence.flatMap(({ facts }) => facts[field] ?? []));

/** All facts remain assertions; contradictory retained sources never silently overwrite one another. */
export function evidenceStatus(candidate: AdviceCandidate, task: Task): "ready" | "missing_evidence" | "conflicting_evidence" {
  const needed = NEEDED[task].map(field => recordedValues(candidate, field).size);
  if (needed.some(size => size > 1)) return "conflicting_evidence";
  return needed.every(size => size === 1) ? "ready" : "missing_evidence";
}

/** Differences worth telling the reader about that do not stop the wine being ranked. */
export function evidenceNotes(candidate: AdviceCandidate, task: Task): AdviceNoteReason[] {
  const notes: AdviceNoteReason[] = [];
  if (agreedGrapes(candidate) === null) notes.push("grapes_differ");
  if (!NEEDED[task].includes("sweetness") && recordedValues(candidate, "sweetness").size > 1) notes.push("sweetness_differs");
  return notes;
}

type Evidence = AdviceCandidate["evidence"][number];
/** The kinds of source these records are, each with its latest date. */
function sourcesOf(records: readonly Evidence[]) {
  const latest = new Map<string, string>();
  for (const { sourceKind, observedAt } of records) {
    const known = latest.get(sourceKind);
    if (!known || Date.parse(observedAt) > Date.parse(known)) latest.set(sourceKind, observedAt);
  }
  return [...latest].map(([sourceKind, observedAt]) => ({ sourceKind, observedAt })).sort((a, b) => a.sourceKind.localeCompare(b.sourceKind));
}

/**
 * Each fact once, and only when the sources agree on it. Facts stand beside the kinds of source that state them and
 * the latest date of each, so no fact ever carries the date of a record that says nothing about it.
 * However many times a wine was recorded this stays short. A very long grape list is left out, since no task needs it.
 * `assertionIds` are the records that state what was included, so a choice can always be traced to all of them.
 */
function traits(candidate: AdviceCandidate): { value: string; assertionIds: string[] } {
  const stated = new Set<Evidence>();
  const groups = new Map<string, { facts: Record<string, string | string[]>; sources: ReturnType<typeof sourcesOf> }>();
  const add = (field: string, value: string | string[], records: readonly Evidence[]) => {
    for (const record of records) stated.add(record);
    const sources = sourcesOf(records), key = JSON.stringify(sources);
    const group = groups.get(key) ?? { facts: {}, sources };
    group.facts[field] = value;
    groups.set(key, group);
  };
  for (const field of ["style", "sweetness", "body"] as const) {
    const values = [...recordedValues(candidate, field)];
    if (values.length === 1) add(field, values[0], candidate.evidence.filter(e => e.facts[field] !== null));
  }
  const included = () => ({ value: JSON.stringify([...groups.values()]), assertionIds: candidate.evidence.filter(e => stated.has(e)).map(e => e.assertionId) });
  const withoutGrapes = included();
  const grapes = agreedGrapes(candidate);
  if (!grapes?.length) return withoutGrapes;
  add("grapes", grapes, candidate.evidence.filter(e => e.facts.grapes.length > 0));
  const withGrapes = included();
  return withGrapes.value.length <= MAX_TRAITS_LENGTH ? withGrapes : withoutGrapes;
}

/** No SQL, scopes, counts, locations, photos, costs, bearer or source-ref text reach the model. */
export function decisionInput(request: AdviceRequest, candidates: AdviceCandidate[]): WineDecisionInput {
  return {
    task: request.task, disclosure: "private", query: request.query,
    candidates: candidates.map((c, i) => ({ id: `wine_${i}`, description: `${c.producerName} / ${c.wineName} / ${c.vintageYear ?? c.vintageKind} / ${sizeWords(c)}`.slice(0, 1000) })),
    evidence: candidates.map((c, i) => ({ key: `wine_${i}_traits`, sourceId: `owner_sources_${i}`, value: traits(c).value })),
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
    const reason = evidenceStatus(wine, request.task);
    if (reason === "ready") ready.push(wine);
    else base.excluded.push({ packageId: wine.packageId, reason });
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
    confidence: decision.confidence, supportingAssertionIds: traits(winner).assertionIds,
  });
}
