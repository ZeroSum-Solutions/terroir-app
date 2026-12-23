import { describe, expect, it } from "vitest";
import type { ReconciliationInput } from "./contract";
import { reconcile } from "./index";
import {
  after, before, cutoff, early, id, link, named, only, packageId, pour, refund, rows, sale, shift, undo,
} from "./fixtures.test-helper";

type Observation = ReconciliationInput["observations"][number];
const row = (n: number, base: Partial<Observation>): Observation =>
  ({ ...sale, id: id(n), sourceEventId: `line-${n}`, ...base });
const refunded = row(70, { financialStatus: "refund", occurredAt: cutoff });

describe("two vintages with equal and opposite gaps", () => {
  const other = id(50);
  /** The first vintage counts 150 ml over, the second 150 ml short. */
  const pair = (changes: Partial<ReconciliationInput>) => {
    const input = shift(1650, changes);
    const [mine] = input.packages;
    input.packages.push({
      ...structuredClone(mine), packageId: other, vintageYear: 2022,
      count: { ...mine.count, eventIds: [id(51)], sealedPackageCount: 1, openMl: 600 },
    });
    return input;
  };
  const kinds = (input: ReconciliationInput) => rows(reconcile(input)).flatMap(item => item.candidates.map(one => one.kind));

  it("look like a swap when nothing else is recorded", () => {
    expect(kinds(pair({}))).toEqual(["wrong_package_or_vintage", "wrong_package_or_vintage"]);
  });

  it("are not called a swap while a refund of one has no sale in the records given", () => {
    const result = reconcile(pair({ observations: [refunded] }));
    expect(rows(result).map(item => [item.varianceMl, item.unexplainedMl])).toEqual([[150, 150], [-150, -150]]);
    expect(rows(result).flatMap(item => item.candidates.filter(one => one.kind === "wrong_package_or_vintage"))).toEqual([]);
  });

  it("are not called a swap while a refund of either one is unpaired", () => {
    const input = pair({ observations: [{ ...refunded, packageId: other }] });
    expect(kinds(input)).not.toContain("wrong_package_or_vintage");
  });

  it("give the refund its sale, and still no swap, once the earlier sale is among the records", () => {
    const result = reconcile(pair({ observations: [row(60, { occurredAt: early }), refunded] }));
    expect(rows(result)[0]).toMatchObject({ varianceMl: 150, unexplainedMl: 0 });
    expect(rows(result)[1]).toMatchObject({ varianceMl: -150, unexplainedMl: -150 });
  });
});

describe("a sale whose pour came after the cutoff", () => {
  const poured = { ...pour, occurredAt: after };
  const matched = { ...link, linkedAt: after };
  const night = (changes: Partial<ReconciliationInput>) => shift(750, {
    observations: [sale, { ...refunded, quantityMl: 150 }], events: [poured], links: [matched], ...changes,
  }, undefined, { sealedPackageCount: 0, openMl: 600 });

  it("explains its own ml once, and does not stand behind a refund too", () => {
    const result = only(reconcile(night({})));
    expect(result).toMatchObject({ varianceMl: 300, unexplainedMl: 150 });
    expect(named(result).filter(([, ml]) => Number(ml) > 0)).toEqual([["pour_after_cutoff", 150, [sale.id, pour.id, link.id]]]);
  });

  it("stands behind the refund when that pour was taken back", () => {
    const result = only(reconcile(night({ events: [poured, { ...undo, occurredAt: "2026-01-01T19:00:00.000000Z" }] })));
    expect(named(result).filter(([, ml]) => Number(ml) > 0)).toEqual([["void_or_refund", 150, [sale.id, refunded.id]]]);
  });
});

describe("a pour matched to an earlier sale with several versions", () => {
  const old = row(60, { occurredAt: early, sourceEventId: "line-42" });
  const matched = { ...link, observationId: old.id };
  const night = (...observations: Observation[]) =>
    reconcile(shift(1350, { observations, events: [{ ...pour, occurredAt: before }], links: [matched] }));

  it("is explained by the sale when the till record has one version", () => {
    expect(only(night(old))).toMatchObject({ packageId, varianceMl: -150, unexplainedMl: 0 });
  });

  it("stays unexplained when another version disagrees, here or under a wine left out", () => {
    const single = night(old);
    const revised = night(old, { ...old, id: id(61), sourceRevision: "b", quantityMl: 75 });
    const elsewhere = night({ ...old, disputed: true });
    for (const result of [revised, elsewhere]) {
      expect(only(result)).toMatchObject({ varianceMl: -150, unexplainedMl: -150 });
      expect(only(result).candidates).toEqual([]);
      expect(result.inputSha256).not.toBe(single.inputSha256);
    }
  });
});
