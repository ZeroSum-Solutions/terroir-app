import { describe, expect, it } from "vitest";
import { briefCardSchema } from "./contract";
import { countOverdueCard, openTooLongCard, varianceCard, type VarianceInput } from "./rules";

const NOW = new Date("2026-12-22T18:00:00.000Z");
const id = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const VENUE = id(1);
const gap = (n: number, unexplainedMl: number) => ({ packageId: id(n), label: `Wine ${n}`, countedMl: 600, unexplainedMl, countedAt: "2026-12-21T23:00:00.000000Z" });
const variance = (gaps: VarianceInput["gaps"], over: Partial<VarianceInput> = {}): VarianceInput =>
  ({ venueId: VENUE, cutoff: "2026-12-21T23:00:00.000000Z", inputSha256: "a".repeat(64), gaps, ...over });
const bottle = (n: number, openedAt: string | null, remainingMl = 400) => ({ bottleId: id(n), label: `Wine ${n}`, place: "Bar fridge", remainingMl, openedAt });
const open = (bottles: ReturnType<typeof bottle>[]) => ({ venueId: VENUE, observedAt: "2026-12-22T17:59:00.000Z", bottles });

describe("variance card", () => {
  it("lists gaps of 50 ml or more, largest first whatever the direction", () => {
    const card = briefCardSchema.parse(varianceCard(variance([gap(2, 50), gap(3, -49), gap(4, -300), gap(5, 120)])));
    expect(card.evidence.map((item) => item.subjectId)).toEqual([id(4), id(5), id(2)]);
    expect(card.evidence[0].detail).toBe("Counted 600 ml, 300 ml less than records explain");
    expect(card.evidence[1].detail).toBe("Counted 600 ml, 120 ml more than records explain");
    expect(card.evidence[0].at).toEqual({ label: "Counted", time: "2026-12-21T23:00:00.000000Z" });
    expect(card.action.path).toBe("/pilot/count");
  });

  it("gives no card without evidence", () => {
    expect(varianceCard(variance([]))).toBeNull();
    expect(varianceCard(variance([gap(2, -49), gap(3, 0)]))).toBeNull();
    expect(varianceCard(variance([gap(2, -400)], { inputSha256: null }))).toBeNull();
  });

  it("keeps its key for the same data in any order and changes it for a new count", () => {
    const first = varianceCard(variance([gap(2, -100), gap(3, -100)]));
    expect(varianceCard(variance([gap(3, -100), gap(2, -100)]))).toEqual(first);
    expect(varianceCard(variance([gap(2, -100)], { cutoff: "2026-12-22T01:00:00.000000Z", inputSha256: "b".repeat(64) }))?.key).not.toBe(first?.key);
  });

  it("says when rows are left out", () => {
    const card = briefCardSchema.parse(varianceCard(variance([2, 3, 4, 5, 6, 7].map((n) => gap(n, -100 * n)))));
    expect(card.title).toContain("6 ");
    expect(card.evidence).toHaveLength(5);
    expect(card.detail).toContain("Showing the 5 largest.");
  });
});

describe("open too long card", () => {
  it("names bottles past three days, oldest first, with age and place and no claim about the wine", () => {
    const card = briefCardSchema.parse(openTooLongCard(open([
      bottle(2, "2026-12-18T18:00:00Z"), bottle(3, "2026-12-12T18:00:00Z"), bottle(4, "2026-12-19T18:00:00Z"),
    ]), NOW));
    expect(card.evidence.map((item) => item.subjectId)).toEqual([id(3), id(2)]);
    expect(card.title).toBe("2 bottles open for 3 days or more");
    expect(card.evidence[0].detail).toBe("Bar fridge · open 10 days · 400 ml left");
    expect(card.detail).toContain("Check before pouring");
    expect(card.action.path).toBe("/pilot/service");
    expect(JSON.stringify(card)).not.toMatch(/spoil|gone off|bad|preserv/i);
  });

  it("gives no card for unknown openings, empty bottles or recent ones", () => {
    expect(openTooLongCard(open([bottle(2, null), bottle(3, "2026-12-01T00:00:00Z", 0), bottle(4, "2026-12-22T00:00:00Z")]), NOW)).toBeNull();
  });

  it("keeps its key as time passes and as the bottle is poured, and changes it when another bottle joins", () => {
    const first = openTooLongCard(open([bottle(2, "2026-12-12T18:00:00Z")]), NOW);
    expect(openTooLongCard(open([bottle(2, "2026-12-12T18:00:00Z", 100)]), new Date("2026-12-23T18:00:00Z"))?.key).toBe(first?.key);
    expect(openTooLongCard(open([bottle(2, "2026-12-12T18:00:00Z"), bottle(3, "2026-12-13T18:00:00Z")]), NOW)?.key).not.toBe(first?.key);
  });
});

describe("count overdue card", () => {
  const counted = (countedAt: string) => ({ venueId: VENUE, lastCount: { sessionId: id(9), countedAt }, stock: null });
  const stock = (sealedBottles: number, openBottles: number) => ({ venueId: VENUE, lastCount: null, stock: { sealedBottles, openBottles, observedAt: "2026-12-22T17:59:00.000Z" } });

  it("appears only once the last count is more than seven days old", () => {
    expect(countOverdueCard(counted("2026-12-15T18:00:00.000Z"), NOW)).toBeNull();
    const card = briefCardSchema.parse(countOverdueCard(counted("2026-12-15T17:59:59.999Z"), NOW));
    expect(card.title).toBe("Last count was 7 days ago");
    expect(card.evidence[0].at).toEqual({ label: "Counted", time: "2026-12-15T17:59:59.999Z" });
  });

  it("asks for a first count only where there is stock", () => {
    const card = briefCardSchema.parse(countOverdueCard(stock(12, 1), NOW));
    expect(card.evidence[0].detail).toBe("12 sealed bottles and 1 open bottle");
    expect(countOverdueCard(stock(0, 0), NOW)).toBeNull();
    expect(countOverdueCard({ venueId: VENUE, lastCount: null, stock: null }, NOW)).toBeNull();
  });
});
