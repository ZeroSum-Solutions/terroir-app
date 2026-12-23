import { describe, expect, it } from "vitest";
import type { CountLine } from "./count-progress";
import { compareCountWalk, findNextUnreviewed, groupWalkByPlace, orderCountWalk, signedCountDifference, summarizeCountWalk } from "./count-walk";

function line(key: string, patch: Partial<CountLine> = {}): CountLine {
  const kind = patch.kind ?? (key.startsWith("lot:") ? "lot" : "bottle");
  return { key, id: key, kind, locationId: kind === "lot" ? `${key}-place` : "", location: "Shelf 1", wine: "Wine",
    value: "1", expected: 1, max: kind === "bottle" ? 750 : 1000, valid: true, reviewed: false, difference: 0, ...patch };
}

describe("orderCountWalk", () => {
  it("orders by place with numeric collation, then open bottles before sealed lots, then wine, then key", () => {
    const lines = [
      line("lot:c", { location: "Shelf 10", wine: "Alpha" }),
      line("bottle:b", { location: "shelf 2", wine: "Zeta" }),
      line("lot:a", { location: "Shelf 2", wine: "Alpha" }),
      line("bottle:z", { location: "Shelf 10", wine: "Beta" }),
      line("bottle:a", { location: "Shelf 10", wine: "Beta" }),
      line("bottle:y", { location: "Shelf 10", wine: "alpha" }),
    ];
    expect(orderCountWalk(lines).map(item => item.key)).toEqual(["lot:a", "bottle:b", "bottle:y", "bottle:a", "bottle:z", "lot:c"]);
  });
  it("puts wines with nothing expected last within their own place", () => {
    const empty = { nothingExpected: true, expected: 0, value: "0" };
    const lines = [line("lot:a", { wine: "Alpha", ...empty }), line("lot:b", { wine: "Beta" }), line("lot:g", { wine: "Gamma", ...empty }), line("lot:s", { wine: "Syrah" }), line("lot:n", { location: "Shelf 2", wine: "Aglianico" })];
    expect(orderCountWalk(lines).map(item => item.key)).toEqual(["lot:b", "lot:s", "lot:a", "lot:g", "lot:n"]);
  });
  it("does not mutate its input and is deterministic for any input order", () => {
    const lines = [line("lot:b", { location: "B" }), line("bottle:a", { location: "A" }), line("lot:a", { location: "A" })];
    const copy = [...lines];
    const first = orderCountWalk(lines).map(item => item.key);
    expect(lines).toEqual(copy);
    expect(orderCountWalk([...lines].reverse()).map(item => item.key)).toEqual(first);
    expect(first).toEqual(["bottle:a", "lot:a", "lot:b"]);
  });
  it("keeps labels that differ only by case apart so each exact place stays contiguous", () => {
    const lines = [line("bottle:1", { location: "bin a" }), line("lot:2", { location: "Bin A" }), line("bottle:3", { location: "Bin A" })];
    expect(lines.slice().sort(compareCountWalk).map(item => item.location)).toEqual(["Bin A", "Bin A", "bin a"]);
  });
});

describe("groupWalkByPlace", () => {
  it("groups each place once, in walk order, with lines in walk order", () => {
    const groups = groupWalkByPlace([
      line("lot:1", { location: "Rack 2" }), line("bottle:2", { location: "Rack 10" }), line("bottle:3", { location: "Rack 2" }),
    ]);
    expect(groups.map(group => group.location)).toEqual(["Rack 2", "Rack 10"]);
    expect(groups[0].lines.map(item => item.key)).toEqual(["bottle:3", "lot:1"]);
  });
  it("returns no groups for no lines", () => {
    expect(groupWalkByPlace([])).toEqual([]);
  });
});

describe("findNextUnreviewed", () => {
  const ordered = [line("bottle:1", { reviewed: true }), line("bottle:2"), line("bottle:3", { reviewed: true }), line("bottle:4")];
  it("starts from the top without a current key", () => {
    expect(findNextUnreviewed(ordered)?.key).toBe("bottle:2");
    expect(findNextUnreviewed(ordered, null)?.key).toBe("bottle:2");
  });
  it("moves after the current key and wraps from the top", () => {
    expect(findNextUnreviewed(ordered, "bottle:2")?.key).toBe("bottle:4");
    expect(findNextUnreviewed(ordered, "bottle:4")?.key).toBe("bottle:2");
  });
  it("returns the current line when it is the only unreviewed line", () => {
    expect(findNextUnreviewed([line("bottle:1"), line("bottle:2", { reviewed: true })], "bottle:1")?.key).toBe("bottle:1");
  });
  it("starts from the top when the current key is unknown", () => {
    expect(findNextUnreviewed(ordered, "missing")?.key).toBe("bottle:2");
  });
  it("returns null when every line is reviewed or there are no lines", () => {
    expect(findNextUnreviewed([line("bottle:1", { reviewed: true })])).toBeNull();
    expect(findNextUnreviewed([])).toBeNull();
  });
});

describe("summarizeCountWalk", () => {
  it("summarises the whole cutoff with per-place breakdown, discrepancies and invalid lines in walk order", () => {
    const summary = summarizeCountWalk([
      line("lot:far", { location: "Shelf 10", wine: "Chablis", expected: 6, value: "4", difference: -2, reviewed: true }),
      line("bottle:near", { location: "Shelf 2", wine: "Albarino", expected: 400, value: "450", difference: 50 }),
      line("bottle:bad", { location: "Shelf 10", wine: "Zinfandel", expected: 300, value: "abc", valid: false, difference: null }),
      line("lot:ok", { location: "Shelf 2", wine: "Barolo", expected: 3, value: "3", difference: 0, reviewed: true }),
    ]);
    expect(summary).toMatchObject({ total: 4, reviewed: 2, remaining: 2, invalid: 1, discrepancies: 2, ready: false });
    expect(summary.placeBreakdown).toEqual([
      { location: "Shelf 2", total: 2, reviewed: 1, discrepancies: 1, invalid: 0 },
      { location: "Shelf 10", total: 2, reviewed: 1, discrepancies: 1, invalid: 1 },
    ]);
    expect(summary.discrepancyLines).toEqual([
      { key: "bottle:near", wine: "Albarino", location: "Shelf 2", kind: "bottle", expected: 400, observed: 450, difference: 50 },
      { key: "lot:far", wine: "Chablis", location: "Shelf 10", kind: "lot", expected: 6, observed: 4, difference: -2 },
    ]);
    expect(summary.invalidLines.map(item => item.key)).toEqual(["bottle:bad"]);
  });
  it("lists a line whose deliveries change stock although the total agrees", () => {
    const summary = summarizeCountWalk([line("lot:a", { uneven: true })]);
    expect(summary.discrepancies).toBe(1); expect(summary.discrepancyLines[0]).toMatchObject({ expected: 1, observed: 1, uneven: true });
  });
  it("is ready only when there are lines and every line is reviewed and valid", () => {
    expect(summarizeCountWalk([]).ready).toBe(false);
    expect(summarizeCountWalk([line("bottle:1", { reviewed: true })]).ready).toBe(true);
    expect(summarizeCountWalk([line("bottle:1", { reviewed: true }), line("bottle:2")]).ready).toBe(false);
    expect(summarizeCountWalk([line("bottle:1", { reviewed: true, valid: false, difference: null })]).ready).toBe(false);
  });
});

describe("signedCountDifference", () => {
  it("signs the difference and uses ml for bottles and packages for lots", () => {
    expect(signedCountDifference("bottle", 50)).toBe("+50 ml");
    expect(signedCountDifference("bottle", -25)).toBe("−25 ml");
    expect(signedCountDifference("lot", -1)).toBe("−1 bottle");
    expect(signedCountDifference("lot", 3)).toBe("+3 bottles");
  });
});
