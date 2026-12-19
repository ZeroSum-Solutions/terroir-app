import { describe, expect, it } from "vitest";
import type { ReconciliationInput } from "./contract";
import { reconcile } from "./index";
import {
  before, chain, cutoff, early, id, loss, nextCutoff, only, opening, pour, rows, shift, table,
} from "./fixtures.test-helper";

// Inside the second window of a chain, and after it.
const later = "2026-01-02T09:00:00.000000Z";
const beyond = "2026-01-02T18:00:00.000001Z";
const comp = loss("comp", 41, 150, pour.id);

/**
 * Package A holds the comp and its pour. Package B is the same wine and count
 * session, another vintage, and counts `siblingMl`.
 */
function venue(changes: Partial<ReconciliationInput>, countedMl: number, siblingMl: number) {
  const input = shift(countedMl, changes);
  const sibling = structuredClone(input.packages[0]);
  Object.assign(sibling, { packageId: id(40), vintageYear: 2022 });
  sibling.count = {
    ...sibling.count, eventIds: [id(91)], sealedPackageCount: Math.floor(siblingMl / 750), openMl: siblingMl % 750,
  };
  input.packages.push(sibling);
  return rows(reconcile(input)).map(row => ({
    variance: row.varianceMl, unexplained: row.unexplainedMl,
    candidates: row.candidates.map(item => [item.kind, item.attributedMl, item.evidenceIds]),
  }));
}

describe("a comp and its pour in different windows", () => {
  it("control: a standalone comp before opening offers the pour as unmatched and no swap", () => {
    const [a, b] = venue({ events: [pour], movements: [{ ...loss("comp", 41, 150), occurredAt: early }] }, 1350, 1650);
    expect(a.candidates).toEqual([["unmatched_pour", -150, [pour.id]]]);
    expect(b.candidates).toEqual([]);
  });

  it("names a comp booked before opening for its pour in the window, and offers no swap", () => {
    const [a, b] = venue({ events: [pour], movements: [{ ...comp, occurredAt: early }] }, 1350, 1650);
    expect(a).toEqual({ variance: -150, unexplained: 0, candidates: [["comp_in_earlier_window", -150, [pour.id, comp.id]]] });
    expect(b).toEqual({ variance: 150, unexplained: 150, candidates: [] });
  });

  it("names a pour before opening for its comp in the window, and offers no swap", () => {
    const [a, b] = venue({ events: [{ ...pour, occurredAt: early }], movements: [comp] }, 1500, 1350);
    expect(a).toEqual({ variance: 150, unexplained: 0, candidates: [["pour_in_earlier_window", 150, [pour.id, comp.id]]] });
    expect(b).toEqual({ variance: -150, unexplained: -150, candidates: [] });
  });

  it("names a pour after cutoff for its comp in the window, and offers no swap", () => {
    const [a, b] = venue({ events: [{ ...pour, occurredAt: "2026-01-01T18:00:00.000003Z" }], movements: [comp] }, 1500, 1350);
    expect(a).toEqual({ variance: 150, unexplained: 0, candidates: [["pour_after_cutoff", 150, [pour.id, comp.id]]] });
    expect(b).toEqual({ variance: -150, unexplained: -150, candidates: [] });
  });

  it("explains a pour by a comp booked exactly at cutoff", () => {
    const row = only(reconcile(shift(1350, { events: [pour], movements: [{ ...comp, occurredAt: cutoff }] })));
    expect(table(row)).toEqual([1350, 1350, 1350, 0, 0]);
    expect(row.candidates).toEqual([]);
  });

  it("names nothing for a pour before opening that is undone by cutoff", () => {
    const undone = { ...pour, id: id(17), kind: "undo" as const, occurredAt: before, reversesEventId: pour.id };
    const row = only(reconcile(shift(1500, { events: [{ ...pour, occurredAt: early }, undone], movements: [comp] })));
    expect([row.varianceMl, row.unexplainedMl]).toEqual([150, 150]);
    expect(row.candidates).toEqual([]);
  });

  it("names nothing for a pour before opening that is undone at opening, and pins the undo", () => {
    const undone = { ...pour, id: id(17), kind: "undo" as const, occurredAt: opening, reversesEventId: pour.id };
    const input = shift(1500, { events: [{ ...pour, occurredAt: early }, undone], movements: [comp] });
    const result = reconcile(input);
    expect(table(only(result))).toEqual([1350, 1500, 1500, 150, 150]);
    expect(only(result).candidates).toEqual([]);
    input.events[1].id = id(18);
    expect(reconcile(input).inputSha256).not.toBe(result.inputSha256);
  });

  it("names nothing for a pour after cutoff that is undone, and pins the undo", () => {
    const late = { ...pour, occurredAt: "2026-01-01T18:00:00.000003Z" };
    const undone = { ...late, id: id(17), kind: "undo" as const, reversesEventId: pour.id };
    const input = shift(1500, { events: [late, undone], movements: [comp] });
    const result = reconcile(input);
    expect(table(only(result))).toEqual([1350, 1500, 1500, 150, 150]);
    expect(only(result).candidates).toEqual([]);
    input.events[1].id = id(18);
    expect(reconcile(input).inputSha256).not.toBe(result.inputSha256);
  });
});

// Every placement of a comp and its pour over two adjacent windows, with each
// count equal to the stock really on hand. A difference a bound comp proves is
// always named, and the physical balance falls once.
const instants = [early, opening, before, cutoff, later, nextCutoff, beyond];
const grid = instants.flatMap(compAt => instants.map(pourAt => [compAt, pourAt] as const));

describe.each(grid)("a comp at %s bound to its pour at %s", (compAt, pourAt) => {
  const pool = { events: [{ ...pour, occurredAt: pourAt }], movements: [{ ...comp, occurredAt: compAt }] };
  const physical = (input: ReconciliationInput) => only(reconcile(input)).physicalMl;
  const firstMl = physical(chain(pool, 0, 0)[0]);
  const secondMl = physical(chain(pool, firstMl, 0)[1]);
  const windows = chain(pool, firstMl, secondMl).map(input => only(reconcile(input)));

  it("leaves no difference unnamed in either window", () => {
    expect(windows.map(row => row.unexplainedMl)).toEqual([0, 0]);
  });

  it("deducts the pour physically once", () => {
    const poured = pourAt !== early && pourAt !== opening && pourAt !== beyond;
    expect(secondMl).toBe(poured ? 1350 : 1500);
  });
});
