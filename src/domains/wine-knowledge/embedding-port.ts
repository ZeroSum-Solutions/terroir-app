import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import type { Similarity } from "./find-wines";
import { FACT_FIELDS } from "./pairing-guide";
import { valueWord } from "./plain-words";
import { recordedFact, recordedGrapes } from "./recorded-facts";

/** Turns text into vectors. Nothing uses one by default; search is complete without it. */
export interface EmbeddingPort {
  readonly id: string;
  embed(texts: readonly string[], signal?: AbortSignal): Promise<readonly (readonly number[])[]>;
}

/** Only the label and the facts every source agrees on. No counts, places, costs or source names. */
export function embeddingText(wine: AdviceCandidate): string {
  const facts = FACT_FIELDS.map(field => recordedFact(wine, field)).filter(f => f.status === "known").map(f => valueWord(f.values[0].value));
  return [wine.producerName, wine.wineName, ...facts, ...new Set(recordedGrapes(wine).flatMap(list => list.grapes))].join(" ");
}

function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0, sizeA = 0, sizeB = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; sizeA += a[i] ** 2; sizeB += b[i] ** 2; }
  return sizeA > 0 && sizeB > 0 ? dot / Math.sqrt(sizeA * sizeB) : 0;
}

/**
 * Scores the given wines and no others. A reply that doesn't fit the question scores nothing, so a
 * broken embedding leaves the ranking exactly as the recorded facts made it.
 */
export async function similarityTo(port: EmbeddingPort, query: string, candidates: readonly AdviceCandidate[], signal?: AbortSignal): Promise<Similarity> {
  if (!query.trim() || !candidates.length) return new Map();
  const vectors = await port.embed([query, ...candidates.map(embeddingText)], signal);
  const usable = vectors.length === candidates.length + 1 && vectors[0].length > 0
    && vectors.every(v => v.length === vectors[0].length && v.every(Number.isFinite));
  return usable ? new Map(candidates.map((wine, i) => [wine.packageId, cosine(vectors[0], vectors[i + 1])])) : new Map();
}
