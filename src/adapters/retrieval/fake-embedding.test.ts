import { describe, expect, it } from "vitest";
import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { embeddingText, similarityTo, type EmbeddingPort } from "@/domains/wine-knowledge/embedding-port";
import { findWines } from "@/domains/wine-knowledge/find-wines";
import { createFakeEmbedding } from "./fake-embedding";

const wine = (n: number, wineName: string): AdviceCandidate => {
  const packageId = `00000000-0000-4000-8000-00000000000${n}`;
  return {
    packageId, producerName: "House", wineName, vintageKind: "year", vintageYear: 2020, volumeMl: 750, sealedPackages: 1, openBottles: 0,
    evidence: [{ assertionId: `00000000-0000-5000-8000-00000000000${n}`, packageId, sourceKind: "owner_tasting", sourceRef: "Private list", observedAt: "2026-11-01T00:00:00.000Z", recordedAt: "2026-11-01T00:00:00.000Z", facts: { grapes: ["Syrah"], style: "red", sweetness: null, body: "full" } }],
  };
};
const wines = [wine(1, "Alpha"), wine(2, "Beta")];
const ids = (similarity?: ReadonlyMap<string, number>) => findWines(wines, "steak", { similarity }).matches.map(m => m.packageId);

describe("fake embedding", () => {
  it("gives the same vectors every time", async () => {
    const texts = ["red beta", "alpha", ""];
    expect(await createFakeEmbedding().embed(texts)).toEqual(await createFakeEmbedding().embed(texts));
  });
  it("stops when it is cancelled", async () => {
    await expect(createFakeEmbedding().embed(["a"], AbortSignal.abort())).rejects.toThrow();
  });
  it("sends the label and agreed facts, never stock or source names", () => {
    expect(embeddingText(wines[0])).toBe("House Alpha red full body Syrah");
  });
  it("only reorders wines the facts rank the same", async () => {
    expect(ids()).toEqual(wines.map(w => w.packageId));
    const similarity = await similarityTo(createFakeEmbedding(), "beta", wines);
    expect(ids(similarity)).toEqual([wines[1].packageId, wines[0].packageId]);
    const plain = findWines(wines, "steak"), scored = findWines(wines, "steak", { similarity });
    expect(new Set(scored.matches)).toEqual(new Set(plain.matches));
  });
  it("cannot add a wine that is out of scope", () => {
    expect(ids(new Map([["00000000-0000-4000-8000-000000000099", 1]]))).toEqual(wines.map(w => w.packageId));
  });
  it("ignores a reply that does not fit the question", async () => {
    const broken = (reply: number[][]): EmbeddingPort => ({ id: "broken", embed: async () => reply });
    for (const reply of [[], [[1], [1]], [[1], [1], [1, 2]], [[1], [NaN], [1]], [[], [], []]]) {
      expect((await similarityTo(broken(reply), "steak", wines)).size).toBe(0);
    }
  });
});
