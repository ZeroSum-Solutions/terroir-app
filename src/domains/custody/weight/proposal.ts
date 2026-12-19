import type { z } from "zod";

import { serviceCommandSchema, type ServiceCommand } from "../physical-command";
import { weightEvidenceSchema, weightRequestSchema, type ParsedWeight } from "./contract";

// Nominal factors for synthetic proposals, pending bench calibration.
const densityMgPerMl = {
  dry: 990, // Water is about 1 g/ml, ethanol lowers the density of dry wine.
  sweet: 1_090, // scale-weight-pours.md estimates up to about 10% above dry from sugar.
  sparkling: 1_000, // Near water, dissolved CO2 and sugar add mass to the dry base.
};

// Allow 2 g of endpoint error, then clamp to empty/full. This is an input
// guard, not a claim about scale accuracy.
const toleranceMg = 2_000;

type Missing = "missing_baseline" | "unknown_density";
type Refusal = Missing | "invalid_contract" | "invalid_reading" | "scope_mismatch"
  | "wrong_bottle" | "stale_version" | "bottle_not_open" | "same_reading"
  | "reading_increased" | "not_recorded_sealed" | "capacity_mismatch"
  | "implausible_tare" | "outside_capacity" | "previous_volume_mismatch";

export type WeightResult =
  | { kind: "refused"; reason: Refusal }
  | { kind: "change_only"; reason: Missing | "zero_pour"; changeDg: number }
  | {
    kind: "proposal";
    command: Extract<ServiceCommand, { kind: "pour" }>;
    evidence: z.infer<typeof weightEvidenceSchema>;
  };

// Same name-based UUIDv8 derivation as agents/conversation/ids.ts. The
// immutable reading ID belongs to the bottle, independent of who retries.
async function operationKey({ bottle, reading }: ParsedWeight) {
  const parts = ["terroir.custody.weight.v1", bottle.tenantId, bottle.venueId,
    bottle.bottleId, bottle.stateVersion, reading.readingId, "operation"];
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts)));
  const bytes = new Uint8Array(digest).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function mass(sample: ParsedWeight["previous"]) {
  const grossMg = sample.grossDg * 100;
  const closureMg = sample.closureDg * 100;
  return { readingId: sample.readingId, grossMg, closureMg, withoutClosureMg: grossMg - closureMg };
}

function measure(sample: ReturnType<typeof mass>, emptyMg: number, fullLiquidMg: number, density: number) {
  const { readingId, grossMg, closureMg, withoutClosureMg } = sample;
  const netMg = withoutClosureMg - emptyMg;
  if (netMg < -toleranceMg || netMg > fullLiquidMg + toleranceMg) return null;
  const boundedMg = Math.min(fullLiquidMg, Math.max(0, netMg));
  const remainingMl = Math.floor((2 * boundedMg + density) / (2 * density));
  return { readingId, grossMg, closureMg, netMg, remainingMl };
}

function refused(reason: Refusal): WeightResult {
  return { kind: "refused", reason };
}

/** A review payload only. The caller supplies the last accepted weighing
 * for this bottle and the current authoritative physical snapshot. */
export async function proposeWeightPour(input: unknown): Promise<WeightResult> {
  const parsed = weightRequestSchema.safeParse(input);
  if (!parsed.success) {
    const badReading = parsed.error.issues.some(({ path }) => path[0] === "reading" || path[0] === "previous");
    return refused(badReading ? "invalid_reading" : "invalid_contract");
  }
  const { scope, bottle, reading, previous, baseline, wineType, intent } = parsed.data;
  const { tenantId, venueId, bottleId, capturedCapacityMl, stateVersion } = bottle;
  if (scope.tenantId !== tenantId || scope.venueId !== venueId) return refused("scope_mismatch");
  if (reading.bottleId !== bottleId || previous.bottleId !== bottleId
    || (baseline && baseline.bottleId !== bottleId)) return refused("wrong_bottle");
  if (reading.expectedVersion !== stateVersion) return refused("stale_version");
  if (previous.readingId === reading.readingId) return refused("same_reading");

  const before = mass(previous);
  const after = mass(reading);
  if (after.grossMg > before.grossMg || after.withoutClosureMg > before.withoutClosureMg) {
    return refused("reading_increased");
  }
  // Positive change is gross mass lost, including a removed closure.
  const changeDg = previous.grossDg - reading.grossDg;
  if (!baseline || wineType === "unknown") {
    const reason = !baseline ? "missing_baseline" : "unknown_density";
    return intent === "absolute" ? refused(reason) : { kind: "change_only", reason, changeDg };
  }
  if (bottle.status !== "open") return refused("bottle_not_open");
  if (baseline.kind === "sealed") {
    if (!baseline.recordedSealed) return refused("not_recorded_sealed");
    if (baseline.statedMl !== capturedCapacityMl) return refused("capacity_mismatch");
  }
  const density = densityMgPerMl[wineType];
  const fullLiquidMg = capturedCapacityMl * density;
  const emptyMg = baseline.kind === "tare" ? baseline.emptyDg * 100
    : (baseline.sealedDg - baseline.corkAndCapsuleDg) * 100 - fullLiquidMg;
  // Broad glass plausibility envelope by format, allowing heavy sparkling
  // bottles. For 750 ml this admits 250–1350 g. Never use it to infer tare.
  if (emptyMg < 100_000 + 200 * capturedCapacityMl || emptyMg > 450_000 + 1_200 * capturedCapacityMl) {
    return refused("implausible_tare");
  }

  const prior = measure(before, emptyMg, fullLiquidMg, density);
  const current = measure(after, emptyMg, fullLiquidMg, density);
  if (!prior || !current) return refused("outside_capacity");
  // A manual pour or correction may have superseded the previous weighing.
  if (prior.remainingMl !== bottle.remainingMl) return refused("previous_volume_mismatch");
  const pourMl = prior.remainingMl - current.remainingMl;
  if (pourMl === 0) return { kind: "change_only", reason: "zero_pour", changeDg };

  const command = {
    version: 1, ...scope, kind: "pour", operationKey: await operationKey(parsed.data),
    bottleId, lotId: bottle.lotId, wineId: bottle.wineId, capturedCapacityMl,
    expectedVersion: stateVersion, expectedRemainingMl: bottle.remainingMl,
    expectedStatus: bottle.status, amountMl: pourMl,
  } as const;
  serviceCommandSchema.parse(command);
  const evidence = weightEvidenceSchema.parse({
    baseline, wineType, densityMgPerMl: density, fullLiquidMg, emptyMg,
    previous: prior, reading: current, pourMl,
  });
  return { kind: "proposal", command, evidence };
}
