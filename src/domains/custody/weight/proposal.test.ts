import { describe, expect, it } from "vitest";

import { previewServiceCommand, serviceCommandSchema, serviceInputSchema } from "../physical-command";
import type { WeightRequest } from "./contract";
import { proposeWeightPour } from "./proposal";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const scope = { actorId: id(1), tenantId: id(2), venueId: id(3) };
const bottleId = id(10);
const bottle = {
  tenantId: scope.tenantId, venueId: scope.venueId, bottleId, lotId: id(4), wineId: id(5),
  capturedCapacityMl: 750, remainingMl: 750, stateVersion: 3, status: "open",
} as const;
const sealed = {
  kind: "sealed", bottleId, recordedSealed: true, statedMl: 750,
  sealedDg: 12_525, corkAndCapsuleDg: 100,
} as const;
const tare = { kind: "tare", bottleId, emptyDg: 5_000 } as const;
const previous = { readingId: id(11), bottleId, grams: "1252.5", closureDg: 100 };
const reading = { readingId: id(12), bottleId, grams: "1094", closureDg: 0, expectedVersion: 3 };
const dry = { scope, bottle, wineType: "dry", baseline: sealed, previous, reading,
  intent: "observe" } satisfies WeightRequest;
const sweet = {
  ...dry, wineType: "sweet",
  bottle: { ...bottle, capturedCapacityMl: 375, remainingMl: 300 },
  baseline: { ...tare, emptyDg: 3_000 },
  previous: { ...previous, grams: "627", closureDg: 0 },
  reading: { ...reading, grams: "518" },
} satisfies WeightRequest;
const sparkling = {
  ...dry, wineType: "sparkling",
  bottle: { ...bottle, capturedCapacityMl: 1500, remainingMl: 1500 },
  baseline: { ...sealed, statedMl: 1500, sealedDg: 27_300, corkAndCapsuleDg: 300 },
  previous: { ...previous, grams: "2730", closureDg: 300 },
  reading: { ...reading, grams: "2450" },
} satisfies WeightRequest;

async function proposal(input: WeightRequest) {
  const result = await proposeWeightPour(input);
  if (result.kind !== "proposal") throw new Error(result.reason);
  return result;
}

describe("typed weight proposals", () => {
  it("derives glass from the sealed mass and retains the exact pour prestate and arithmetic", async () => {
    const { command, evidence } = await proposal({ ...dry, intent: "absolute" });
    expect(command).toEqual({
      version: 1, ...scope, bottleId, lotId: bottle.lotId, wineId: bottle.wineId,
      capturedCapacityMl: 750, expectedVersion: 3, expectedRemainingMl: 750,
      expectedStatus: "open", kind: "pour", operationKey: expect.any(String), amountMl: 150,
    });
    expect(serviceCommandSchema.parse(command)).toEqual(command);
    const { operationKey, kind, amountMl } = command;
    expect(serviceInputSchema.parse({ operationKey, kind, amountMl })).toEqual({ operationKey, kind, amountMl });
    expect(previewServiceCommand(command, bottle, scope).remainingMl).toBe(600);
    expect(evidence).toEqual({
      baseline: sealed, wineType: "dry", densityMgPerMl: 990,
      fullLiquidMg: 742_500, emptyMg: 500_000, pourMl: 150,
      previous: { readingId: previous.readingId, grossMg: 1_252_500,
        closureMg: 10_000, netMg: 742_500, remainingMl: 750 },
      reading: { readingId: reading.readingId, grossMg: 1_094_000,
        closureMg: 0, netMg: 594_000, remainingMl: 600 },
    });
  });

  it.each([
    [sweet, 300_000, 1090, 200, 100],
    [sparkling, 1_200_000, 1000, 1250, 250],
    [{ ...dry, baseline: tare }, 500_000, 990, 600, 150],
  ] as const)("uses bottle-specific mass and density for fixture %#", async (input, emptyMg, density, ml, pour) => {
    const { command, evidence } = await proposal(input);
    expect(evidence).toMatchObject({
      baseline: input.baseline, emptyMg, densityMgPerMl: density, reading: { remainingMl: ml }, pourMl: pour,
    });
    expect(command.amountMl).toBe(pour);
    expect(previewServiceCommand(command, input.bottle, scope).remainingMl).toBe(ml);
  });

  it("retains sub-decigram precision in the derived tare of a half bottle", async () => {
    const { evidence } = await proposal({
      ...sweet, baseline: { ...sealed, statedMl: 375, sealedDg: 7188 },
    });
    expect(evidence.fullLiquidMg).toBe(408_750);
    expect(evidence.emptyMg).toBe(300_050);
    expect(evidence.reading.netMg).toBe(217_950);
    expect(evidence.pourMl).toBe(100);
  });

  it("accounts for a stopper still on the bottle and rounds exact halves up", async () => {
    const halfway = { ...sparkling.reading, grams: "2460.5", closureDg: 100 };
    expect((await proposal({ ...sparkling, reading: halfway })).command.amountMl).toBe(249);
    expect((await proposal({ ...sparkling, reading: { ...halfway, grams: "2460.4" } })).command.amountMl).toBe(250);
  });

  it("replays one canonical key per bottle, version and immutable reading", async () => {
    const key = async (input: WeightRequest) => (await proposal(input)).command.operationKey;
    const original = await key(dry);
    expect(original).toBe("fc19cd04-4457-8f62-8812-31bb72302808");
    expect(await key(structuredClone(dry))).toBe(original);
    expect(await key({ ...dry, reading: { ...reading, readingId: reading.readingId.toUpperCase() } })).toBe(original);
    expect(await key({ ...dry, scope: { ...scope, actorId: id(99) } })).toBe(original);
    expect(await key({ ...dry, reading: { ...reading, readingId: id(13) } })).not.toBe(original);
    expect(await key({ ...dry, bottle: { ...bottle, stateVersion: 4 },
      reading: { ...reading, expectedVersion: 4 } })).not.toBe(original);
    const other = { bottleId: id(14) };
    expect(await key({ ...dry, bottle: { ...bottle, ...other }, baseline: { ...sealed, ...other },
      reading: { ...reading, ...other }, previous: { ...previous, ...other } })).not.toBe(original);
  });
});

describe("no proposal", () => {
  it.each([
    [{ ...dry, baseline: null }, "missing_baseline"],
    [{ ...dry, wineType: "unknown", baseline: tare }, "unknown_density"],
    [{ ...dry, wineType: "unknown" }, "unknown_density"],
  ] as const)("reports gross change only and refuses absolute volume for fixture %#", async (input, reason) => {
    expect(await proposeWeightPour(input)).toEqual({ kind: "change_only", reason, changeDg: 1585 });
    expect(await proposeWeightPour({ ...input, intent: "absolute" })).toEqual({ kind: "refused", reason });
  });

  it.each([["1242.5", 100], ["1242.4", 101], ["1242.1", 104]])(
    "reports the change when %s g rounds to no pour", async (grams, changeDg) => {
      expect(await proposeWeightPour({ ...dry, reading: { ...reading, grams } }))
        .toEqual({ kind: "change_only", reason: "zero_pour", changeDg });
    });

  it("refuses a reading bound to a stale bottle version", async () => {
    expect(await proposeWeightPour({ ...dry, bottle: { ...bottle, stateVersion: 4 } }))
      .toEqual({ kind: "refused", reason: "stale_version" });
  });

  it.each([
    ["not_recorded_sealed", { baseline: { ...sealed, recordedSealed: false } }],
    ["capacity_mismatch", { baseline: { ...sealed, statedMl: 375 } }],
    ["implausible_tare", { baseline: { ...sealed, sealedDg: 10_024 } }],
    ["implausible_tare", { baseline: { ...sealed, sealedDg: 21_026 } }],
    ["implausible_tare", { baseline: { ...tare, emptyDg: 1 } }],
    ["wrong_bottle", { reading: { ...reading, bottleId: id(23) } }],
    ["wrong_bottle", { previous: { ...previous, bottleId: id(23) } }],
    ["wrong_bottle", { baseline: { ...sealed, bottleId: id(23) } }],
    ["wrong_bottle", { baseline: { ...tare, bottleId: id(23) } }],
    ["scope_mismatch", { scope: { ...scope, tenantId: id(23) } }],
    ["scope_mismatch", { scope: { ...scope, venueId: id(23) } }],
    ["bottle_not_open", { bottle: { ...bottle, status: "sealed" } }],
    ["same_reading", { reading: { ...reading, readingId: previous.readingId } }],
    ["reading_increased", { reading: { ...reading, grams: "1252.6", closureDg: 110 } }],
    ["reading_increased", { reading: { ...reading, grams: "1242.6" } }],
    ["outside_capacity", { reading: { ...reading, grams: "497.9" } }],
    ["outside_capacity", { previous: { ...previous, grams: "1254.6" } }],
    ["previous_volume_mismatch", { bottle: { ...bottle, remainingMl: 700 } }],
    ["invalid_contract", { amountMl: 200 }],
    ["invalid_contract", { baseline: { ...sealed, emptyDg: 5_000 } }],
    ["invalid_reading", { reading: { ...reading, remainingMl: 500 } }],
    ["invalid_contract", { baseline: { ...sealed, corkAndCapsuleDg: -1 } }],
    ["invalid_reading", { previous: { ...previous, grams: "0" } }],
    ["invalid_reading", { reading: { ...reading, closureDg: -1 } }],
    ["invalid_reading", { reading: { ...reading, closureDg: 1_001 } }],
    ["invalid_reading", { reading: { ...reading, grams: "1", closureDg: 10 } }],
  ])("refuses %s for %j", async (reason, overrides) => {
    expect(await proposeWeightPour({ ...dry, ...overrides })).toEqual({ kind: "refused", reason });
  });

  it.each(["0", "0.0", "-1", "50000.1", "100000", "1e3", " 10", "10.01", "NaN", "", 500, null])(
    "rejects invalid typed grams %j even with no baseline", async (grams) => {
      expect(await proposeWeightPour({ ...dry, baseline: null, reading: { ...reading, grams } }))
        .toEqual({ kind: "refused", reason: "invalid_reading" });
    });
});

describe("conversion invariants", () => {
  it("accepts exactly 2 g of endpoint drift and clamps at both ends", async () => {
    const { evidence } = await proposal({ ...dry, previous: { ...previous, grams: "1254.5" },
      reading: { ...reading, grams: "498" } });
    expect(evidence.previous.remainingMl).toBe(750);
    expect(evidence.reading.remainingMl).toBe(0);
    expect(evidence.pourMl).toBe(750);
  });

  it.each([dry, sweet, sparkling])("is bounded, monotone and conserves whole ml for $wineType", async (input) => {
    const { emptyMg, previous: prior } = (await proposal(input)).evidence;
    let last = -1;
    for (let dg = emptyMg / 100; dg <= (prior.grossMg - prior.closureMg) / 100; dg += 13) {
      const grams = `${Math.floor(dg / 10)}.${dg % 10}`;
      const result = await proposeWeightPour({ ...input, reading: { ...input.reading, grams } });
      if (result.kind === "change_only" && result.reason === "zero_pour") {
        last = input.bottle.remainingMl;
        continue;
      }
      if (result.kind !== "proposal") throw new Error(result.reason);
      const remaining = result.evidence.reading.remainingMl;
      expect(remaining).toBeGreaterThanOrEqual(0);
      expect(remaining).toBeLessThanOrEqual(input.bottle.capturedCapacityMl);
      expect(remaining).toBeGreaterThanOrEqual(last);
      expect(result.command.amountMl).toBe(input.bottle.remainingMl - remaining);
      last = remaining;
    }
  });
});
