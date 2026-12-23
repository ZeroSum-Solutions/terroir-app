import { describe, expect, it } from "vitest";

import { BOTTLE_EVENT_KINDS } from "@/domains/custody/bottle-event-kinds";
import { createReadToolRegistry } from "./index";
import type { BottleHistoryOutput } from "./bottle-history";
import { TOOL_BOTTLE_EVENT_KINDS, type BottleEventRow } from "./ports";
import { bottleRecord, context, fakePorts, id, isPlainJson, OTHER_BUSINESS } from "./fixtures.test-helper";

const event = (n: number, kind: BottleEventRow["kind"], beforeMl: number, afterMl: number, reverses: number | null = null): BottleEventRow => ({
  eventId: id(1000 + n), kind, occurredAt: `2026-06-${String(n).padStart(2, "0")}T18:00:00.000Z`,
  recordedAt: `2026-06-${String(n).padStart(2, "0")}T18:00:01.000Z`, locationId: id(401), beforeMl, afterMl,
  statusAfter: afterMl === 0 ? "closed" : "open", reversesEventId: reverses === null ? null : id(1000 + reverses),
});

const history = [
  event(1, "open", 750, 750), event(2, "pour", 750, 600), event(3, "pour", 600, 450),
  event(4, "waste", 450, 400), event(5, "undo", 400, 450, 4),
];

async function run(input: object, records = [bottleRecord({ events: history })], maxRows = 50) {
  const { ports, calls } = fakePorts({ bottles: records });
  const result = await createReadToolRegistry(ports).run(context({ maxRows }), "bottle_history", input);
  return { ...result, data: result.data as BottleHistoryOutput, calls };
}

describe("bottle_history", () => {
  it("knows every kind of event that custody records", () => {
    expect(TOOL_BOTTLE_EVENT_KINDS).toEqual(BOTTLE_EVENT_KINDS);
  });

  it("says where the bottle is, what is left and what happened, with evidence for each", async () => {
    const { data, evidence, truncated } = await run({ bottleId: id(501) });
    expect(truncated).toBe(false);
    if (!data.found) throw new Error("expected found");
    expect(data.bottle).toMatchObject({ place: "Rack 1", remainingMl: 450, capacityMl: 750, status: "open" });
    expect(data.events.map((row) => row.changeMl)).toEqual([0, -150, -150, -50, 50]);
    // The undone waste is not counted.
    expect(data.totals).toEqual({ events: 5, pouredMl: 300, wastedMl: 0 });
    expect(evidence[0]).toMatchObject({ kind: "bottle", id: id(501) });
    // Most relevant first: the bottle now, then its events newest first.
    expect(evidence.slice(1).map((ref) => ref.id)).toEqual(data.events.map((row) => row.eventId).reverse());
  });

  it("counts a write-off as waste unless it was undone", async () => {
    const lost = [event(1, "open", 750, 750), event(2, "pour", 750, 600), event(3, "write_off", 600, 0)];
    const closed = await run({ bottleId: id(501) }, [bottleRecord({ events: lost, status: "closed", remainingMl: 0 })]);
    expect(closed.data).toMatchObject({ totals: { events: 3, pouredMl: 150, wastedMl: 600 } });
    const undone = await run({ bottleId: id(501) }, [bottleRecord({ events: [...lost, event(4, "undo", 0, 600, 3)], remainingMl: 600 })]);
    expect(undone.data).toMatchObject({ totals: { events: 4, pouredMl: 150, wastedMl: 0 } });
  });

  it("returns plain JSON only", async () => {
    const result = await run({ bottleId: id(501) });
    expect(isPlainJson(result.data) && isPlainJson(result.evidence)).toBe(true);
    expect(JSON.parse(JSON.stringify({ data: result.data, evidence: result.evidence })))
      .toEqual({ data: result.data, evidence: result.evidence });
  });

  it("keeps one evidence ref for the bottle: 200 events show the latest 199, truncated, without totals", async () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ ...event(1, "count", 450, 450), eventId: id(2000 + i),
      occurredAt: new Date(Date.UTC(2026, 4, 1, 0, i)).toISOString() }));
    const { data, evidence, truncated } = await run({ bottleId: id(501) }, [bottleRecord({ events: many })], 200);
    if (!data.found) throw new Error("expected found");
    expect(evidence).toHaveLength(200);
    expect(evidence[0]).toMatchObject({ kind: "bottle" });
    expect(data.events).toHaveLength(199);
    expect(data.events[198].eventId).toBe(id(2199));
    expect(truncated).toBe(true);
    expect(data.totals).toBeUndefined();
    const fits = await run({ bottleId: id(501) }, [bottleRecord({ events: many.slice(1) })], 200);
    expect(fits).toMatchObject({ truncated: false, data: { totals: { events: 199 } } });
    expect(fits.evidence).toHaveLength(200);
  });

  it("keeps the latest events when it cuts, and drops the partial totals", async () => {
    const { data, truncated, evidence } = await run({ bottleId: id(501) }, undefined, 2);
    expect(truncated).toBe(true);
    if (!data.found) throw new Error("expected found");
    expect(data.events.map((row) => row.eventId)).toEqual([id(1004), id(1005)]);
    expect(data.totals).toBeUndefined();
    expect(evidence).toHaveLength(3);
  });

  it("reports a missing bottle as not found, with no numbers", async () => {
    const { data, evidence } = await run({ bottleId: id(599) });
    expect(data).toEqual({ found: false, bottleId: id(599) });
    expect(evidence).toEqual([]);
  });

  it("answers a bottle with no events, citing the bottle", async () => {
    const { data, evidence } = await run({ bottleId: id(501) }, [bottleRecord({ events: [] })]);
    expect(data).toMatchObject({ found: true, events: [], totals: { events: 0, pouredMl: 0, wastedMl: 0 } });
    expect(evidence).toEqual([expect.objectContaining({ kind: "bottle" })]);
  });

  it("shows a retired bottle with no place", async () => {
    const { data } = await run({ bottleId: id(501) }, [bottleRecord({ retired: true, status: "closed", remainingMl: 0, place: null, identity: null })]);
    if (!data.found) throw new Error("expected found");
    expect(data.bottle).toMatchObject({ retired: true, place: null, wine: null });
  });

  it("says the place is unavailable, with no invented location, when only the bottle's place row is missing", async () => {
    const { data } = await run({ bottleId: id(501) }, [bottleRecord({ place: null, identity: null, placeUnavailable: true })]);
    if (!data.found) throw new Error("expected found");
    expect(data.bottle).toMatchObject({ retired: false, status: "open", remainingMl: 450, place: null, locationId: null, placeUnavailable: true });
    expect(isPlainJson(data)).toBe(true);
  });

  it("keeps the known wine id when the wine's display name is unavailable, and says so", async () => {
    const { data, evidence } = await run({ bottleId: id(501) }, [bottleRecord({ place: null, identity: null, placeUnavailable: true })]);
    if (!data.found) throw new Error("expected found");
    expect(data.bottle).toMatchObject({ wineId: id(101), wine: null });
    expect(evidence[0].label).toMatch(/Wine name unavailable/);
    expect(JSON.stringify([data, evidence])).not.toMatch(/wine unknown/i);
    const placed = await run({ bottleId: id(501) });
    if (!placed.data.found) throw new Error("expected found");
    expect(placed.data.bottle).toMatchObject({ wineId: id(101), wine: "Producer 1 · Cuvee 1 · 2020 · 750 ml" });
  });

  it("marks only that case: a placed bottle and a retired one carry no placeUnavailable", async () => {
    for (const record of [bottleRecord(), bottleRecord({ retired: true, status: "closed", remainingMl: 0, place: null, identity: null })]) {
      const { data } = await run({ bottleId: id(501) }, [record]);
      if (!data.found) throw new Error("expected found");
      expect(data.bottle).not.toHaveProperty("placeUnavailable");
    }
  });

  it("refuses a bottle from another business", async () => {
    await expect(run({ bottleId: id(501) }, [bottleRecord({ businessId: OTHER_BUSINESS })])).rejects.toMatchObject({ code: "scope_mismatch" });
  });

  it("rejects an id that is not a record id", async () => {
    await expect(run({ bottleId: "bottle 1" })).rejects.toMatchObject({ code: "invalid_input" });
  });
});
