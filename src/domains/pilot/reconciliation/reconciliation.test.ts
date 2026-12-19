import { describe, expect, it } from "vitest";
import { reconcile } from "./index";
import {
  ReconciliationError, reconciliationInputSchema, reconciliationResultSchema, type ReconciliationInput,
} from "./contract";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const before = "2026-01-01T18:00:00.000001Z";
const cutoff = "2026-01-01T18:00:00.000002Z";
const after = "2026-01-01T18:00:00.000003Z";
const packageId = id(1);
const base = { packageId, occurredAt: before };
const receipt = { ...base, kind: "receive" as const, id: id(10), packageCount: 1 };
const transfer = { ...base, kind: "transfer_in" as const, id: id(11), packageCount: 1, receivedAt: cutoff };
const sale = {
  ...base, id: id(12), quantityMl: 150, recordedAt: before, financialStatus: "sale" as const,
  sourceSystem: "synthetic_csv_v2" as const, sourceEventId: "line-1", sourceRevision: "a",
  sourceRef: "Synthetic shift", provenance: "synthetic" as const, mappingVersionId: id(13),
  possibleDuplicateOf: null,
};
const pour = { ...base, id: id(14), bottleId: id(15), kind: "pour" as const, quantityMl: 150 };
const link = { id: id(16), observationId: sale.id, physicalEventId: pour.id, linkedAt: before };
const undo = { ...pour, id: id(17), kind: "undo" as const, occurredAt: cutoff, reversesEventId: pour.id };
const correction = { ...base, id: id(18), kind: "correction" as const, deltaMl: -90, occurredAt: cutoff };
const reverse = { ...base, id: id(19), kind: "reverse" as const, reversesMovementId: receipt.id, occurredAt: cutoff };
const linked = { observations: [sale], events: [pour], links: [link] };
const voided = { ...sale, id: id(20), sourceEventId: "line-2", financialStatus: "void" as const };
const refund = { ...sale, id: id(21), sourceEventId: "line-3", financialStatus: "refund" as const, quantityMl: 50 };
const duplicate = { ...sale, id: id(22), sourceEventId: "line-4", possibleDuplicateOf: sale.id };
const abstention = {
  id: id(23), sourceSystem: sale.sourceSystem, sourceEventId: "line-5", sourceRevision: "a",
  occurredAt: before, financialStatus: sale.financialStatus, reason: "No reviewed recipe",
  hint: { id: id(24), packageId, quantityMl: 75 },
};

function shift(countedMl: number, changes: Partial<ReconciliationInput> = {}): ReconciliationInput {
  const openMl = countedMl % 750;
  return {
    scope: { tenantId: id(2), venueId: id(3), actorId: id(4) }, cutoff,
    packages: [{
      packageId, wineId: id(5), vintageYear: 2021, packageVolumeMl: 750,
      opening: { sealedPackageCount: 2, openMl: 0 },
      count: { sessionId: id(6), eventIds: [id(7)], countedAt: cutoff,
        sealedPackageCount: (countedMl - openMl) / 750, openMl },
    }],
    movements: [], observations: [], unmapped: [], links: [], events: [], ...structuredClone(changes),
  };
}

const golden: [string, ReconciliationInput, number[], [string, number, string[]][]][] = [
  ["clean close", shift(2110, {
    movements: [receipt, transfer, { ...base, kind: "transfer_out", id: id(30), packageCount: 1 },
      { ...base, kind: "breakage", id: id(31), quantityMl: 50 },
      { ...base, kind: "comp", id: id(32), quantityMl: 20 },
      { ...base, kind: "waste", id: id(33), quantityMl: 30 }],
    events: [{ ...pour, kind: "waste", quantityMl: 40 }],
  }), [2110, 2110, 2110, 0, 0], []],
  ["voids and refunds", shift(1275, { observations: [voided, refund] }),
    [1500, 1500, 1275, -225, -25], [["void_or_refund", -150, [voided.id]], ["void_or_refund", -50, [refund.id]]]],
  ["suspected duplicate import", shift(1350, { ...linked, observations: [sale, duplicate] }),
    [1200, 1350, 1350, 150, 0], [["duplicate_import", 150, [sale.id, duplicate.id]]]],
  ["unmatched pours", shift(1200, { events: [pour, { ...pour, id: id(34) }] }),
    [1500, 1200, 1200, -300, 0], [["unmatched_pour", -150, [pour.id]], ["unmatched_pour", -150, [id(34)]]]],
  ["late receipt", shift(2250, { movements: [{ ...receipt, occurredAt: after }] }),
    [1500, 1500, 2250, 750, 0], [["late_receipt", 750, [receipt.id]]]],
  ["transfer in flight", shift(1500, { movements: [{ ...transfer, receivedAt: after }] }),
    [2250, 1500, 1500, -750, 0], [["transfer_not_received", -750, [transfer.id]]]],
  ["concurrent correction", shift(1500, { movements: [correction] }),
    [1410, 1410, 1500, 90, 90], []],
  ["receipt reversal", shift(1500, { movements: [reverse, receipt] }),
    [1500, 1500, 1500, 0, 0], []],
  ["one linked sale and pour reduce expected stock exactly once", shift(1350, linked),
    [1350, 1350, 1350, 0, 0], []],
  ["unlinked sale", shift(1500, { observations: [sale] }),
    [1350, 1500, 1500, 150, 150], []],
  ["reversed link leaves commercial sale intact", shift(1500, { ...linked, events: [pour, undo] }),
    [1350, 1500, 1500, 150, 150], []],
  ["undone unmatched pour", shift(1500, { events: [undo, pour] }), [1500, 1500, 1500, 0, 0], []],
  ["undone waste", shift(1500, { events: [undo, { ...pour, kind: "waste" }] }),
    [1500, 1500, 1500, 0, 0], []],
  ["unmapped sale with independent hint", shift(1400, { unmapped: [abstention] }),
    [1500, 1500, 1400, -100, -25], [["unmapped_sale", -75, [abstention.id, abstention.hint.id]]]],
];

describe("closing shifts in whole ml", () => {
  it.each(golden)("%s", (_, input, table, candidates) => {
    const result = reconcile(input);
    expect(result.cutoff).toBe(cutoff);
    expect(result.rows).toHaveLength(1);
    const [row] = result.rows;
    expect([row.expectedMl, row.physicalMl, row.countedMl, row.varianceMl, row.unexplainedMl]).toEqual(table);
    expect(row.commercialMl).toBe(row.expectedMl);
    expect(row.candidates.map(c => [c.kind, c.attributedMl, c.evidenceIds])).toEqual(candidates);
  });
});

it("preserves links and undo history at the cutoff", () => {
  const input = shift(1350, { ...linked, events: [pour, undo] });
  expect(reconcile(input).rows[0].links).toEqual([{ ...link, reversed: true }]);
  input.events[1].occurredAt = after;
  expect(reconcile(input).rows[0]).toEqual(reconcile(shift(1350, linked)).rows[0]);
  input.links[0].linkedAt = after;
  expect(reconcile(input).rows[0]).toMatchObject({
    links: [], candidates: [{ kind: "unmatched_pour", attributedMl: 0 }],
  });
});

it("includes exact cutoff across offsets, excludes the next microsecond", () => {
  const input = shift(1500, {
    movements: [{ ...receipt, occurredAt: "2026-01-01T10:00:00.000002-08:00" },
      { ...reverse, occurredAt: after }, { ...correction, occurredAt: after },
      { ...transfer, occurredAt: after, receivedAt: null }],
    observations: [{ ...sale, occurredAt: after, recordedAt: after }],
    links: [{ ...link, linkedAt: after }], events: [{ ...pour, occurredAt: after }],
    unmapped: [{ ...abstention, occurredAt: after }],
  });
  expect(reconcile(input)).toMatchObject({ unmapped: [], rows: [{
    expectedMl: 2250, physicalMl: 2250, effects: [{ id: receipt.id }], candidates: [], links: [],
  }] });
});

it("keeps an abstention visible without guessing a package or amount", () => {
  const line = { ...abstention, hint: null };
  expect(reconcile(shift(1200, { unmapped: [line] }))).toMatchObject({
    unmapped: [line], rows: [{ candidates: [], unexplainedMl: -300 }],
  });
});

function pair() {
  const input = shift(750);
  const second = shift(2250).packages[0];
  second.packageId = id(40);
  second.vintageYear = 2022;
  second.count.eventIds = [id(42), id(41)];
  input.packages.push(second);
  return input;
}

it("requires unique equal and opposite evidence for a possible count swap", () => {
  const input = pair();
  const rows = reconcile(input).rows;
  expect(rows.map(row => row.candidates)).toEqual([-750, 750].map(attributedMl => [{
    kind: "wrong_package_or_vintage", attributedMl, evidenceIds: [id(7), id(41), id(42)],
  }]));
  input.packages[1].wineId = id(50);
  expect(reconcile(input).rows.map(row => row.unexplainedMl)).toEqual([-750, 750]);
  const ambiguous = pair();
  const third = structuredClone(ambiguous.packages[1]);
  third.packageId = id(51);
  third.count.eventIds = [id(52)];
  ambiguous.packages.push(third);
  expect(reconcile(ambiguous).rows.every(row => !row.candidates.length)).toBe(true);
});

function competing() {
  return shift(1500, {
    observations: [voided, sale, refund, duplicate], unmapped: [abstention],
    movements: [{ ...transfer, receivedAt: null }, { ...receipt, occurredAt: after }],
    events: [pour, { ...pour, id: id(60) }], links: [link],
  });
}

it("allocates evidence in priority order, never changes the balances or overclaims", () => {
  const row = reconcile(competing()).rows[0];
  expect(row.varianceMl).toBe(-450);
  expect(row.candidates.map(c => [c.kind, c.attributedMl])).toEqual([
    ["unmatched_pour", -150], ["void_or_refund", -150], ["void_or_refund", -50],
    ["duplicate_import", 0], ["late_receipt", 0], ["transfer_not_received", -100], ["unmapped_sale", 0],
  ]);
});

it("conserves every signed gap, including partial and opposing candidates", () => {
  for (let counted = 0; counted <= 3600; counted += 37) {
    const input = competing();
    input.packages = shift(counted).packages;
    const [row] = reconcile(input).rows;
    expect(row.expectedMl).toBe(1950);
    expect(row.varianceMl).toBe(counted - 1950);
    let total = row.unexplainedMl;
    for (const candidate of row.candidates) {
      expect(candidate.evidenceIds.length).toBeGreaterThan(0);
      if (candidate.attributedMl) expect(Math.sign(candidate.attributedMl)).toBe(Math.sign(row.varianceMl));
      total += candidate.attributedMl;
    }
    expect(total).toBe(row.varianceMl);
  }
});

it("is byte stable under row, field and evidence permutations without mutating the input", () => {
  const input = competing();
  input.packages = pair().packages;
  const extra = { ...pour, id: id(71) };
  input.events.push(extra);
  input.observations.push({ ...sale, id: id(72), sourceEventId: "line-6" });
  input.links.push({ ...link, id: id(73), observationId: id(72), physicalEventId: extra.id });
  input.unmapped.push({ ...abstention, id: id(74), sourceEventId: "line-7", hint: null });
  const copy = structuredClone(input);
  const expected = JSON.stringify(reconcile(input));
  expect(input).toEqual(copy);
  for (const rows of Object.values(input)) if (Array.isArray(rows)) rows.reverse();
  input.packages[0].count.eventIds.reverse();
  input.observations = input.observations.map(row => Object.fromEntries(Object.entries(row).reverse()) as typeof row);
  expect(JSON.stringify(reconcile(input))).toBe(expected);
});

it("pins cutoff and row contents including changes that leave totals untouched", () => {
  const input = shift(1500, { movements: [correction] });
  const hash = reconcile(input).inputSha256;
  input.cutoff = input.packages[0].count.countedAt = after;
  expect(reconcile(input).inputSha256).not.toBe(hash);
  input.cutoff = input.packages[0].count.countedAt = cutoff;
  input.movements[0].id = id(99);
  expect(reconcile(input).inputSha256).not.toBe(hash);
});

it("traces exact compensations without replaying the original receipt or correction", () => {
  const reversal = { ...reverse, reversesMovementId: correction.id };
  const row = reconcile(shift(1500, { movements: [reversal, correction] })).rows[0];
  expect(row.effects).toEqual([
    { id: correction.id, kind: "correction", commercialDeltaMl: -90, physicalDeltaMl: -90, reversesId: null },
    { id: reverse.id, kind: "reverse", commercialDeltaMl: 90, physicalDeltaMl: 90, reversesId: correction.id },
  ]);
  expect(row.expectedMl).toBe(1500);
});

it("uses economic time for backfilled observations without inferring a refund reversal", () => {
  const input = shift(1350, { observations: [{ ...sale, recordedAt: after }, refund] });
  expect(reconcile(input).rows[0]).toMatchObject({ expectedMl: 1350, physicalMl: 1500, varianceMl: 0 });
});

it("coalesces immutable replays across pages", () => {
  const input = shift(1350, linked);
  expect(reconcile({ ...input, observations: [sale, sale], events: [pour, pour], links: [link, link] }))
    .toEqual(reconcile(input));
});

it("enforces strict and bounded contracts on both sides", () => {
  const input = shift(1500);
  expect(reconciliationInputSchema.safeParse({ ...input, events: Array(10001).fill(pour) }).success).toBe(false);
  const result = reconcile(input);
  expect(reconciliationResultSchema.safeParse({ ...result, rows: [{ ...result.rows[0], unexplainedMl: 1 }] }).success).toBe(false);
  expect(reconciliationResultSchema.safeParse({ ...result, rows: [{ ...result.rows[0], extra: true }] }).success).toBe(false);
});

const invalid: [ReconciliationError["code"], unknown][] = [
  ["invalid_input", { ...shift(1500), extra: true }],
  ["invalid_input", shift(1500, { observations: [{ ...sale, quantityMl: 0.5 }] })],
  ["invalid_input", shift(1500, { cutoff: "2026-01-01T18:00:00.0000001Z" })],
  ["count_cutoff_mismatch", shift(1500, { cutoff: before })],
  ["conflicting_identity", shift(1500, { events: [pour, { ...pour, quantityMl: 100 }] })],
  ["conflicting_identity", shift(1500, { events: [pour], movements: [{ ...receipt, id: pour.id }] })],
  ["unknown_package", shift(1500, { events: [{ ...pour, packageId: id(99) }] })],
  ["invalid_reversal", shift(1500, { events: [undo] })],
  ["invalid_reversal", shift(1500, { events: [pour, { ...undo, quantityMl: 100 }] })],
  ["invalid_reversal", shift(1500, { movements: [receipt, reverse, { ...reverse, id: id(99) }] })],
  ["invalid_reversal", shift(1500, { movements: [{ ...receipt, occurredAt: after }, reverse] })],
  ["invalid_link", shift(1500, { ...linked, events: [{ ...pour, quantityMl: 100 }] })],
  ["invalid_link", shift(1500, { ...linked, observations: [{ ...sale, financialStatus: "void" }] })],
  ["invalid_link", shift(1500, { ...linked, links: [link, { ...link, id: id(99) }] })],
  ["invalid_transfer", shift(1500, { movements: [{ ...transfer, occurredAt: after }] })],
  ["invalid_bottle", shift(1500, { events: [{ ...pour, quantityMl: 751 }] })],
  ["invalid_duplicate", shift(1500, { observations: [duplicate] })],
  ["duplicate_revision", shift(1500, { observations: [sale, { ...sale, id: id(99), sourceSystem: "synthetic_csv_v1" }] })],
  ["ambiguous_revision", shift(1500, { observations: [sale, { ...sale, id: id(99), sourceRevision: "b" }] })],
  ["unsafe_total", shift(1500, { movements: [{ ...correction, deltaMl: Number.MAX_SAFE_INTEGER }] })],
];
it.each(invalid)("rejects %s", (code, input) => {
  expect(() => reconcile(input)).toThrow(new ReconciliationError(code));
});
