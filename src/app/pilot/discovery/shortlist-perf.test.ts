import { describe, expect, it } from "vitest";

import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { findWines } from "@/domains/wine-knowledge/find-wines";
import { nameIndex } from "@/domains/wine-knowledge/name-match";
import { availableCandidates, searchPreparedStock, searchStock, selectedCandidates, selectedFromStock } from "./shortlist";

function makeCandidate(i: number, overrides: Partial<AdviceCandidate> = {}): AdviceCandidate {
  return {
    packageId: `pkg-${i}`,
    producerName: `Domaine Sample ${String(i).padStart(4, "0")}`,
    wineName: i % 3 === 0 ? "Barolo Riserva" : "Cuvée Exemple",
    vintageKind: "year",
    vintageYear: 2018 + (i % 5),
    volumeMl: 750,
    packageKind: "bottle",
    sealedPackages: 4,
    openBottles: 0,
    evidence: [],
    ...overrides,
  };
}

describe("discovery prepared stock and name-index caching", () => {
  it("matches searchStock and selectedCandidates identically when using prepared stock helpers", () => {
    const unsorted: AdviceCandidate[] = [
      makeCandidate(30, { producerName: "Zeta", wineName: "Barolo" }),
      makeCandidate(10, { producerName: "Alpha", wineName: "Barolo", sealedPackages: 0, openBottles: 0 }),
      makeCandidate(20, { producerName: "Beta", wineName: "Barolo" }),
      makeCandidate(40, { producerName: "Gamma", wineName: "Chablis" }),
    ];
    const stock = availableCandidates(unsorted);
    const byId = new Map(stock.map((c) => [c.packageId, c]));

    expect(searchPreparedStock(stock, "", "all", "pairing")).toEqual(searchStock(unsorted, "", "all", "pairing"));
    expect(searchPreparedStock(stock, "barolo", "all", "pairing")).toEqual(searchStock(unsorted, "barolo", "all", "pairing"));
    expect(searchPreparedStock(stock, "barolo", "ready", "pairing")).toEqual(searchStock(unsorted, "barolo", "ready", "pairing"));

    expect(selectedFromStock(byId, ["pkg-30", "pkg-20"])).toEqual(selectedCandidates(unsorted, ["pkg-30", "pkg-20"]));
    expect(selectedFromStock(byId, ["pkg-10"])).toBeNull();
    expect(selectedFromStock(byId, ["pkg-20", "pkg-20"])).toBeNull();
    expect(selectedCandidates(unsorted, ["pkg-30", "pkg-10"])).toBeNull();
  });

  it("rebuilds cached nameIndex if a candidate's label fields are mutated in place", () => {
    const candidate = makeCandidate(1, { producerName: "Clos Ancien", wineName: "Blanc", vintageYear: 2019 });
    const first = nameIndex(candidate);
    expect(first.words.has("ancien")).toBe(true);
    expect(first.words.has("2019")).toBe(true);
    expect(nameIndex(candidate)).toBe(first);

    candidate.wineName = "Nouveau";
    candidate.vintageYear = 2022;
    const second = nameIndex(candidate);
    expect(second).not.toBe(first);
    expect(second.words.has("nouveau")).toBe(true);
    expect(second.words.has("2022")).toBe(true);
    expect(second.words.has("2019")).toBe(false);
  });

  it("produces identical findWines results whether candidates are already sorted or unsorted with out-of-stock rows", () => {
    const unsorted = [
      makeCandidate(3, { producerName: "Tenuta Gamma", wineName: "Barolo" }),
      makeCandidate(1, { producerName: "Tenuta Alpha", wineName: "Barolo" }),
      makeCandidate(2, { producerName: "Tenuta Beta", wineName: "Barolo", sealedPackages: 0, openBottles: 0 }),
    ];
    const prepared = availableCandidates(unsorted);
    expect(findWines(prepared, "barolo")).toEqual(findWines(unsorted, "barolo"));
  });
});
