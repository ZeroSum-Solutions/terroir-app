import { describe, expect, it } from "vitest";
import { ReconciliationError, type ReconciliationInput } from "./contract";
import { reconcile } from "./index";
import {
  abstention, after, base, correction, id, link, loss, only, pour, receipt, sale, shift, table, voided,
} from "./fixtures.test-helper";

// Synthetic instants spread through the window, one second apart from 13:00.
const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 13, 0, n)).toISOString().replace("Z", "000Z");
let next = 1000;
const fresh = () => id(next++);
const line = (n: number) => `bulk-${n}`;

type Observation = ReconciliationInput["observations"][number];
function bulkSale(n: number, changes: Partial<Observation> = {}): Observation {
  return { ...sale, id: fresh(), sourceEventId: line(n), occurredAt: at(n), recordedAt: at(n), ...changes };
}
const bulkPour = (n: number) => ({ ...pour, id: fresh(), occurredAt: at(n) });

function busyShift(): ReconciliationInput {
  const changes: Required<Pick<ReconciliationInput, "movements" | "observations" | "events" | "links">> = {
    movements: [], observations: [], events: [], links: [],
  };
  for (let n = 0; n < 500; n++) {
    const glass = bulkSale(n);
    const poured = bulkPour(n);
    changes.observations.push(glass);
    changes.events.push(poured);
    changes.links.push({ ...link, id: fresh(), observationId: glass.id, physicalEventId: poured.id, linkedAt: at(n) });
  }
  for (let n = 500; n < 600; n++) changes.events.push(bulkPour(n));
  for (let n = 600; n < 700; n++) changes.observations.push(bulkSale(n, { financialStatus: "void" }));
  for (let n = 700; n < 800; n++) {
    const poured = bulkPour(n);
    changes.events.push(poured);
    changes.movements.push({ ...loss("comp", 0, 150, poured.id), id: fresh(), occurredAt: at(n) });
  }
  for (let n = 800; n < 850; n++) changes.movements.push({ ...loss("waste", 0, 30), id: fresh(), occurredAt: at(n) });
  for (let n = 850; n < 875; n++) changes.movements.push({ ...receipt, id: fresh(), occurredAt: at(n) });
  for (let n = 875; n < 900; n++) changes.movements.push({ ...correction, id: fresh(), deltaMl: -10, occurredAt: at(n) });
  const input = shift(62000, changes, undefined, { sealedPackageCount: 200, openMl: 0 });
  return input;
}

describe("the per-row candidate cap", () => {
  it("reconciles a busy shift of 2,000 rows of mixed kinds on one package well inside the cap", () => {
    const input = busyShift();
    const rows = input.movements.length + input.observations.length + input.events.length + input.links.length;
    expect(rows).toBe(2000);
    const row = only(reconcile(input));
    // 500 sales and 100 bound comps debit commercial; 700 pours debit physical once each.
    expect(table(row)).toEqual([77000, 62000, 62000, -15000, 0]);
    expect(row.effects).toHaveLength(input.movements.length + input.observations.length + input.events.length);
    expect(row.links).toHaveLength(500);
    const kinds = row.candidates.map(item => item.kind);
    expect([kinds.filter(kind => kind === "unmatched_pour").length, kinds.filter(kind => kind === "void_or_refund").length])
      .toEqual([100, 100]);
    expect(row.candidates).toHaveLength(200);
    expect(row.candidates.reduce((sum, item) => sum + item.attributedMl, row.unexplainedMl)).toBe(row.varianceMl);
  });

  // One candidate per movement, event and hinted unmapped line, two per paired
  // void, one per duplicate: 10,000 × 3 + voids + pairs + duplicates.
  function saturated(duplicates: number): ReconciliationInput {
    const input = shift(1500);
    for (let n = 0; n < 10000; n++) {
      input.movements.push({ ...receipt, id: fresh(), occurredAt: after });
      input.events.push({ ...pour, id: fresh(), occurredAt: at(n % 3600) });
      input.unmapped.push({ ...abstention, id: fresh(), sourceEventId: line(n), hint: { ...abstention.hint, id: fresh() } });
    }
    const original = { ...sale, id: fresh() };
    input.observations.push(original);
    for (let n = 0; n < duplicates; n++) {
      input.observations.push({ ...sale, id: fresh(), sourceEventId: `dup-${n}`, possibleDuplicateOf: original.id });
    }
    for (let n = input.observations.length; n < 10000; n++) {
      input.observations.push({ ...voided, id: fresh(), sourceEventId: `void-${n}`, occurredAt: base.occurredAt });
    }
    return input;
  }

  it("fills the cap exactly at 40,001 candidates and fails closed one past it", () => {
    expect(only(reconcile(saturated(1))).candidates).toHaveLength(40001);
    expect(() => reconcile(saturated(2))).toThrow(new ReconciliationError("inconsistent_result"));
  }, 60000);
});
