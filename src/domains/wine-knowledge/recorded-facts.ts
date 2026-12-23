import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { readGrape, type GrapeReading } from "./grapes";
import { asTyped } from "./name-match";
import type { FactField } from "./pairing-guide";

type Evidence = AdviceCandidate["evidence"][number];
/** Where a recorded fact came from. Everything shown as a reason carries at least one of these. */
export type FactSource = Pick<Evidence, "assertionId" | "sourceKind" | "sourceRef" | "observedAt">;
export type RecordedValue = { value: string; sources: FactSource[] };
/** One value is known, several are a disagreement, none is not recorded. */
export type RecordedFact = { status: "known" | "disagree" | "unknown"; values: RecordedValue[]; sources: FactSource[] };

const source = ({ assertionId, sourceKind, sourceRef, observedAt }: Evidence): FactSource => ({ assertionId, sourceKind, sourceRef, observedAt });
const newestFirst = (evidence: readonly Evidence[]) => [...evidence].sort((a, b) =>
  Date.parse(b.observedAt) - Date.parse(a.observedAt) || a.assertionId.localeCompare(b.assertionId));

/** Reads only this package's own evidence, so facts can never pass between two vintages or sizes. */
function ownEvidence(wine: AdviceCandidate): Evidence[] {
  return newestFirst(wine.evidence.filter(e => e.packageId === wine.packageId));
}

export function recordedFact(wine: AdviceCandidate, field: FactField): RecordedFact {
  const values = new Map<string, FactSource[]>();
  const sources: FactSource[] = [];
  for (const evidence of ownEvidence(wine)) {
    const value = evidence.facts[field];
    if (value === null) continue;
    sources.push(source(evidence));
    values.set(value, [...values.get(value) ?? [], source(evidence)]);
  }
  return {
    status: values.size === 0 ? "unknown" : values.size === 1 ? "known" : "disagree",
    values: [...values].map(([value, from]) => ({ value, sources: from })), sources,
  };
}

export type GrapeList = { grapes: GrapeReading[]; source: FactSource };
/** Each source's own grape list, read one entry at a time. */
export function recordedGrapes(wine: AdviceCandidate): GrapeList[] {
  return ownEvidence(wine).filter(e => e.facts.grapes.length > 0).map(e => ({ grapes: e.facts.grapes.map(readGrape), source: source(e) }));
}

const grapeKey = (grape: GrapeReading) => grape.clear ? grape.named.map(n => n.key) : [grape.words.join(" ") || asTyped(grape.text)];
/** Whether the sources that name grapes all record the same ones. */
export const sameGrapes = (lists: readonly GrapeList[]) =>
  new Set(lists.map(list => [...new Set(list.grapes.flatMap(grapeKey))].sort().join("|"))).size <= 1;

/** The grapes every source that names any agrees on, as the newest one spells them. Null when they differ. An entry that denies or doubts a grape is left out. */
export function agreedGrapes(wine: AdviceCandidate): string[] | null {
  const lists = recordedGrapes(wine);
  if (!sameGrapes(lists)) return null;
  return lists[0]?.grapes.filter(grape => grape.named.length > 0).map(grape => grape.text) ?? [];
}

export function grapeKeys(wines: readonly AdviceCandidate[]): Set<string> {
  return new Set(wines.flatMap(recordedGrapes).flatMap(list => list.grapes.map(grape => grape.text)));
}
