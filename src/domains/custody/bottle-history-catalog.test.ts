import { describe, expect, it } from "vitest";
import { id, scope } from "./fixtures.test-helper";
import { parseHistoricalBottlePage } from "./bottle-history-catalog";

const summary = (number: number) => ({ bottleId: id(number), lotId: id(5), custodyLocationId: id(8),
  status: "closed", retired: true, identity: { wineId: id(4), packageId: id(9), producerName: "Synthetic Producer",
    wineName: "Synthetic Syrah", vintageKind: "unknown", vintageYear: null, volumeMl: 750 } });
const page = () => ({ version: 1, actorUserId: id(90), scope, after: null, bottles: [summary(100)], nextAfter: null,
  observation: { startedAt: "2026-10-16T23:00:00Z", completedAt: "2026-10-16T23:00:01Z", consistency: "multiquery" } });
describe("historical bottle discovery contract", () => {
  it("retains retired/closed exact identities and explicit empty pages", () => {
    expect(parseHistoricalBottlePage(page()).bottles[0]).toEqual(summary(100));
    expect(parseHistoricalBottlePage({ ...page(), bottles: [] }).bottles).toEqual([]);
    expect(parseHistoricalBottlePage({ ...page(), after: id(99).toUpperCase() }).after).toBe(id(99));
  });
  it("rejects duplicate, reversed, repeated cursor and oversized pages", () => {
    for (const change of [{ bottles: [summary(100), summary(100)] }, { bottles: [summary(101), summary(100)] },
      { after: id(100) }, { after: id(101) }, { bottles: Array.from({ length: 51 }, (_, i) => summary(i + 100)) }]) {
      expect(() => parseHistoricalBottlePage({ ...page(), ...change })).toThrow();
    }
  });
  it("accepts exactly last visible continuation only for a full page", () => {
    const bottles = Array.from({ length: 50 }, (_, i) => summary(i + 100));
    expect(parseHistoricalBottlePage({ ...page(), bottles, nextAfter: id(149) }).nextAfter).toBe(id(149));
    for (const change of [{ nextAfter: id(100) }, { bottles, nextAfter: id(150) }, { bottles, nextAfter: id(148) }]) {
      expect(() => parseHistoricalBottlePage({ ...page(), ...change })).toThrow();
    }
  });
  it("rejects private fields, malformed scope/identity and impossible intervals", () => {
    for (const value of [{ ...page(), cost: 5 }, { ...page(), scope: { ...scope, tenantId: "bad" } },
      { ...page(), bottles: [{ ...summary(100), identity: { ...summary(100).identity, cost: 1 } }] },
      { ...page(), bottles: [{ ...summary(100), identity: { ...summary(100).identity, vintageKind: "year" } }] },
      { ...page(), observation: { ...page().observation, completedAt: "2026-10-15T00:00:00Z" } }]) {
      expect(() => parseHistoricalBottlePage(value)).toThrow();
    }
  });
});
