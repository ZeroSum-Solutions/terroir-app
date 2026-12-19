import { describe, expect, it } from "vitest";
import {
  ReconciliationError, reconciliationResultSchema, type ReconciliationInput, type Unavailable,
} from "./contract";
import { reconcile } from "./index";
import {
  abstention, after, before, chain, cutoff, duplicate, early, id, link, loss, named, only, opening,
  packageId, pour, receipt, refund, reverse, rows, sale, shift, table, undo, voided,
} from "./fixtures.test-helper";

const later = "2026-01-02T09:00:00.000000Z";
const ids = (...values: string[]) => [...values].sort();
const waste = { ...pour, id: id(40), kind: "waste" as const, quantityMl: 40 };

describe("a loss states which physical event it documents", () => {
  it("one waste recorded as an event and as a movement reduces the physical balance exactly once", () => {
    const row = only(reconcile(shift(1460, { events: [waste], movements: [loss("waste", 41, 40, waste.id)] })));
    expect(table(row)).toEqual([1460, 1460, 1460, 0, 0]);
    expect(row.effects).toEqual([
      { id: id(41), kind: "waste", commercialDeltaMl: 0, physicalDeltaMl: 0, reversesId: null, documentsId: waste.id },
      { id: waste.id, kind: "waste", commercialDeltaMl: -40, physicalDeltaMl: -40, reversesId: null, documentsId: null },
    ]);
  });

  it("deducts a standalone loss and a bound loss once each", () => {
    const input = shift(1430, { events: [waste], movements: [loss("comp", 41, 40, waste.id), loss("breakage", 42, 30)] });
    expect(table(only(reconcile(input)))).toEqual([1430, 1430, 1430, 0, 0]);
  });

  it("restores a bound loss once when its event is undone", () => {
    const input = shift(1500, {
      events: [waste, { ...undo, quantityMl: 40, reversesEventId: waste.id }],
      movements: [loss("waste", 41, 40, waste.id)],
    });
    expect(table(only(reconcile(input)))).toEqual([1500, 1500, 1500, 0, 0]);
  });

  const first = shift(1500).packages[0];
  const second = { ...first, packageId: id(44), count: { ...first.count, eventIds: [id(59)] } };
  const refused: [string, Partial<ReconciliationInput>][] = [
    ["a missing event", { events: [], movements: [loss("waste", 41, 40, waste.id)] }],
    ["a movement ID", { events: [waste], movements: [receipt, loss("waste", 41, 40, receipt.id)] }],
    ["a pour, for waste", { events: [{ ...waste, kind: "pour" }], movements: [loss("waste", 41, 40, waste.id)] }],
    ["an undo", { events: [waste, { ...undo, quantityMl: 40, reversesEventId: waste.id }],
      movements: [loss("waste", 41, 40, undo.id)] }],
    ["a different amount", { events: [waste], movements: [loss("waste", 41, 30, waste.id)] }],
    ["another package", { packages: [shift(1500).packages[0], second], events: [waste],
      movements: [{ ...loss("waste", 41, 40, waste.id), packageId: second.packageId }] }],
    ["an event already bound", { events: [waste],
      movements: [loss("waste", 41, 40, waste.id), loss("breakage", 42, 40, waste.id)] }],
  ];
  it.each(refused)("refuses a binding to %s", (_, changes) => {
    expect(() => reconcile(shift(1500, changes))).toThrow(new ReconciliationError("invalid_loss_binding"));
  });
});

describe("an ambiguous source revision", () => {
  const revised = { ...sale, id: id(45), sourceRevision: "b", sourceSystem: "synthetic_csv_v1" as const };
  function venue(changes: Partial<ReconciliationInput>) {
    const input = shift(1500, changes);
    const [first] = input.packages;
    input.packages.push({ ...first, packageId: id(44), count: { ...first.count, eventIds: [id(59)] } });
    return input;
  }

  it("makes only its package unavailable and never picks a winner", () => {
    const other = { ...pour, id: id(46), bottleId: id(47), packageId: id(44) };
    const result = reconcile(venue({ observations: [sale, revised], events: [other] }));
    const [blocked, open] = result.rows;
    expect(blocked).toEqual({
      status: "unavailable", packageId, wineId: id(5), vintageYear: 2021, packageVolumeMl: 750,
      count: shift(1500).packages[0].count, reason: "ambiguous_revision", evidenceIds: ids(sale.id, revised.id),
    });
    for (const field of ["expectedMl", "varianceMl", "unexplainedMl", "candidates"]) expect(blocked).not.toHaveProperty(field);
    expect(open).toMatchObject({ status: "available", expectedMl: 1500, physicalMl: 1350, varianceMl: 0 });
    expect(result.exceptions).toEqual([
      { reason: "ambiguous_revision", evidenceIds: ids(sale.id, revised.id), packageIds: [packageId] },
    ]);
    const forged = { ...(blocked as Unavailable), varianceMl: 0 };
    expect(reconciliationResultSchema.safeParse({ ...result, rows: [forged, open] }).success).toBe(false);
  });

  it("blocks every package its revisions map to", () => {
    const result = reconcile(venue({ observations: [sale, { ...revised, packageId: id(44) }] }));
    expect(result.rows.map(row => row.status)).toEqual(["unavailable", "unavailable"]);
    expect(result.exceptions[0].packageIds).toEqual([packageId, id(44)]);
  });

  it("reports a line that maps to no package at venue level and blocks nothing", () => {
    const line = { ...abstention, id: id(48), sourceRevision: "b", hint: null };
    const result = reconcile(shift(1400, { unmapped: [abstention, line] }));
    expect(result.exceptions).toEqual([
      { reason: "ambiguous_revision", evidenceIds: ids(abstention.id, line.id), packageIds: [] },
    ]);
    expect(table(only(result))).toEqual([1500, 1500, 1400, -100, -100]);
    expect(result.unmapped.map(item => item.id)).toEqual([abstention.id, line.id]);
  });

  it("counts a revision exactly at cutoff, not one at opening", () => {
    const atCutoff = reconcile(shift(1500, { observations: [{ ...sale, occurredAt: cutoff }, { ...revised, occurredAt: after }] }));
    expect(atCutoff.rows[0].status).toBe("unavailable");
    const atOpening = reconcile(shift(1500, {
      observations: [{ ...sale, occurredAt: opening, recordedAt: opening }, { ...revised, occurredAt: after }],
    }));
    expect(atOpening.rows[0].status).toBe("available");
    expect(atOpening.exceptions).toEqual([]);
  });

  it("blocks both windows when the revisions straddle the boundary", () => {
    const pool = { observations: [sale, { ...revised, occurredAt: later, recordedAt: later }] };
    expect(chain(pool, 1500, 1500).map(input => reconcile(input).rows[0].status)).toEqual(["unavailable", "unavailable"]);
  });

  it("still refuses one revision imported twice", () => {
    expect(() => reconcile(shift(1500, { observations: [sale, { ...revised, sourceRevision: "a" }] })))
      .toThrow(new ReconciliationError("duplicate_revision"));
  });
});

describe("voids and refunds in both directions", () => {
  const late = { ...refund, quantityMl: 150, occurredAt: cutoff };
  it("gives back an unlinked sale when the wine stayed", () => {
    const row = only(reconcile(shift(1500, { observations: [sale, late] })));
    expect(table(row)).toEqual([1350, 1500, 1500, 150, 0]);
    expect(named(row)).toEqual([
      ["void_or_refund", 0, [refund.id]], ["void_or_refund", 150, ids(refund.id, sale.id)],
    ]);
  });

  it("gives back a sale from an earlier window", () => {
    const row = only(reconcile(shift(1500, { observations: [{ ...sale, occurredAt: early, recordedAt: early }, late] })));
    expect(named(row)).toEqual([
      ["void_or_refund", 0, [refund.id]], ["void_or_refund", 0, ids(refund.id, sale.id)],
    ]);
  });

  it("offers no give-back without a sale that could take it", () => {
    for (const changes of [
      { observations: [sale, late], events: [pour], links: [link] },
      { observations: [{ ...sale, quantityMl: 100 }, late] },
      { observations: [{ ...sale, occurredAt: cutoff }, { ...late, occurredAt: before }] },
    ]) {
      expect(only(reconcile(shift(1500, changes))).candidates.filter(item => item.evidenceIds.length > 1)).toEqual([]);
    }
  });

  it("uses each sale for one give-back only", () => {
    const row = only(reconcile(shift(1650, { observations: [sale, late, { ...voided, occurredAt: cutoff }] })));
    expect(row.candidates.filter(item => item.evidenceIds.length > 1)).toHaveLength(1);
  });
});

it("names a duplicate import of a sale counted in an earlier window", () => {
  const original = { ...sale, occurredAt: early, recordedAt: early };
  const row = only(reconcile(shift(1500, { observations: [original, duplicate] })));
  expect(table(row)).toEqual([1350, 1500, 1500, 150, 0]);
  expect(named(row)).toEqual([["duplicate_import", 150, ids(sale.id, duplicate.id)]]);
});

it("offers no swap to a row whose gap is already partly explained", () => {
  const input = shift(750, { events: [pour] });
  const other = shift(2250).packages[0];
  input.packages.push({ ...other, packageId: id(49), vintageYear: 2022, count: { ...other.count, eventIds: [id(50)] } });
  const [partial, open] = rows(reconcile(input));
  expect(named(partial)).toEqual([["unmatched_pour", -150, [pour.id]]]);
  expect([partial.unexplainedMl, open.unexplainedMl, open.candidates.length]).toEqual([-600, 750, 0]);
});

describe("withholds a timing candidate the record disproves", () => {
  it("offers no late receipt that a later reversal cancels", () => {
    const late = { ...receipt, occurredAt: after };
    const offered = reconcile(shift(2250, { movements: [late] }));
    expect(named(only(offered))).toEqual([["late_receipt", 750, [receipt.id]]]);
    const withdrawn = reconcile(shift(2250, { movements: [late, { ...reverse, occurredAt: later }] }));
    expect(table(only(withdrawn))).toEqual([1500, 1500, 2250, 750, 750]);
    expect(only(withdrawn).candidates).toEqual([]);
    expect(withdrawn.inputSha256).not.toBe(offered.inputSha256);
  });

  it("offers no pour after cutoff once that pour is undone", () => {
    const pool = { observations: [sale], events: [{ ...pour, occurredAt: after }], links: [{ ...link, linkedAt: later }] };
    expect(named(only(reconcile(shift(1500, pool))))).toEqual([["pour_after_cutoff", 150, ids(sale.id, pour.id, link.id)]]);
    const row = only(reconcile(shift(1500, { ...pool, events: [...pool.events, { ...undo, occurredAt: later }] })));
    expect(table(row)).toEqual([1350, 1500, 1500, 150, 150]);
    expect(row.candidates).toEqual([]);
  });

  it("offers no pour in an earlier window when the link is made after cutoff", () => {
    const pool = { observations: [sale], events: [{ ...pour, occurredAt: early }], links: [{ ...link, linkedAt: after }] };
    const row = only(reconcile(shift(1500, pool)));
    expect(table(row)).toEqual([1350, 1500, 1500, 150, 150]);
    expect([row.candidates, row.links]).toEqual([[], []]);
  });

  it("offers no pour in an earlier window once that pour is undone by cutoff", () => {
    const pool = { observations: [sale], events: [{ ...pour, occurredAt: early }], links: [link] };
    expect(named(only(reconcile(shift(1500, pool))))).toEqual([["pour_in_earlier_window", 150, ids(sale.id, pour.id, link.id)]]);
    const row = only(reconcile(shift(1500, { ...pool, events: [...pool.events, undo] })));
    expect(table(row)).toEqual([1350, 1650, 1500, 150, 150]);
    expect(row.candidates).toEqual([]);
  });
});

describe("the input hash pins exactly what feeds the result", () => {
  const preOpeningSale = { ...sale, id: id(51), sourceEventId: "line-9", occurredAt: early, recordedAt: early };
  const inWindowPour = { ...pour, id: id(52), bottleId: id(53) };
  const latePour = { ...pour, occurredAt: after };
  function rich(): ReconciliationInput {
    return shift(1500, {
      observations: [sale, preOpeningSale],
      events: [latePour, inWindowPour],
      links: [{ ...link, linkedAt: after }, { id: id(54), observationId: preOpeningSale.id, physicalEventId: inWindowPour.id, linkedAt: before }],
      movements: [{ ...receipt, occurredAt: cutoff }],
    });
  }
  const hash = (input: ReconciliationInput) => reconcile(input).inputSha256;
  const strip = (input: ReconciliationInput) => {
    const { inputSha256: _hash, scope: _scope, ...rest } = reconcile(input);
    return rest;
  };

  const same: [string, (input: ReconciliationInput) => void][] = [
    ["a source reference", input => { input.observations[0].sourceRef = "Another synthetic shift"; }],
    ["a recording time", input => { input.observations[1].recordedAt = "2026-01-01T10:00:00Z"; }],
    ["provenance", input => { input.observations[0].provenance = "manual"; }],
    ["the acting person", input => { input.scope.actorId = id(98); }],
    ["the schema version within one source family", input => { input.observations[0].sourceSystem = "synthetic_csv_v1"; }],
    ["the offset spelling of every instant", input => {
      input.openingAt = "2026-01-01T04:00:00-08:00";
      input.cutoff = input.packages[0].count.countedAt = "2026-01-01T10:00:00.000002-08:00";
      input.movements[0].occurredAt = "2026-01-01T19:00:00.000002+01:00";
    }],
    ["an unlinked pour after cutoff", input => { input.events.push({ ...pour, id: id(55), bottleId: id(56), occurredAt: later }); }],
    ["an uncited receipt before opening", input => { input.movements.push({ ...receipt, id: id(57), occurredAt: early }); }],
    ["a bottle identity", input => { input.events[0].bottleId = id(58); }],
  ];
  it.each(same)("ignores %s", (_, change) => {
    const input = rich();
    const [before, result] = [hash(input), strip(input)];
    change(input);
    expect(hash(input)).toBe(before);
    expect(strip(input)).toEqual(result);
  });

  const differs: [string, (input: ReconciliationInput) => void][] = [
    ["the opening instant", input => { input.openingAt = "2026-01-01T13:00:00Z"; }],
    ["the cutoff", input => { input.cutoff = input.packages[0].count.countedAt = "2026-01-01T18:00:00.000005Z"; }],
    ["the tenant", input => { input.scope.tenantId = id(97); }],
    ["the venue", input => { input.scope.venueId = id(96); }],
    ["a count", input => { input.packages[0].count.openMl = 10; }],
    ["an opening", input => { input.packages[0].opening.openMl = 10; }],
    ["an effect amount", input => { input.movements[0] = { ...receipt, occurredAt: cutoff, packageCount: 2 }; }],
    ["a cited sale before opening", input => { input.observations[1].occurredAt = "2026-01-01T10:00:00Z"; }],
    ["a cited pour after cutoff", input => { input.events[0].occurredAt = input.links[0].linkedAt = later; }],
    ["a source revision", input => { input.observations[0].sourceRevision = "c"; }],
    ["an undo that withholds a candidate", input => { input.events.push({ ...undo, occurredAt: later }); }],
  ];
  it.each(differs)("changes with %s", (_, change) => {
    const input = rich();
    const before = hash(input);
    change(input);
    expect(hash(input)).not.toBe(before);
  });
});
