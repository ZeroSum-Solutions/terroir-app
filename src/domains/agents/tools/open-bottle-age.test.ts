import { describe, expect, it } from "vitest";

import { OPEN_BOTTLE_CHECK_DAYS } from "../../custody/open-bottle-age";
import { createReadToolRegistry } from "./index";
import { BUSINESS, bottle, context, id, identity, isPlainJson, lot, OBSERVED, OTHER_VENUE, VENUE } from "./fixtures.test-helper";
import type { OpenBottleAgeOutput } from "./open-bottle-age";
import { opsPorts, type OpsData } from "./ops-fakes.test-helper";
import { TOOL_EVIDENCE_CEILING } from "./contract";
import { TOOL_OPEN_CHECK_DAYS } from "./ports";

const daysAgo = (days: number) => new Date(Date.parse(OBSERVED) - days * 86_400_000).toISOString();
const opened = (n: number, openedAt: string | null) => ({ businessId: BUSINESS, venueId: VENUE, bottleId: id(500 + n), openedAt });

const run = async (data: OpsData, ctx = context()) => {
  const { ports, ops } = opsPorts(data);
  const result = await createReadToolRegistry(ports).run(ctx, "open_bottle_age", {});
  return { ...result, data: result.data as OpenBottleAgeOutput, ops };
};

const stock = {
  lots: [lot(1, 1, 2)],
  bottles: [
    bottle(1, 1, 1, "open", 400), bottle(2, 1, 1, "open", 100, identity(2)), bottle(3, 1, 1, "open", 600, identity(3)),
    bottle(4, 1, 1, "sealed", 750), bottle(5, 1, 1, "closed", 0),
  ],
};

describe("open_bottle_age", () => {
  it("keeps the same threshold as the screen", () => {
    expect(TOOL_OPEN_CHECK_DAYS).toBe(OPEN_BOTTLE_CHECK_DAYS);
  });

  it("lists open bottles longest first, unknown last, and asks only about open ones", async () => {
    const { data, evidence, ops, truncated } = await run({
      stock, openings: [opened(1, daysAgo(1)), opened(2, daysAgo(5)), opened(3, null)],
    });
    expect(ops[0].args[1]).toEqual([id(501), id(502), id(503)]);
    expect(data.bottles.map((row) => [row.bottleId, row.state, row.daysOpen])).toEqual([[id(502), "check", 5], [id(501), "recent", 1], [id(503), "unknown", null]]);
    expect(data.totals).toEqual({ openBottles: 3, check: 1, recent: 1, unknown: 1 });
    expect(truncated).toBe(false);
    const cited = new Set(evidence.map((ref) => `${ref.kind}:${ref.id}`));
    for (const row of data.bottles) for (const ref of row.evidenceIds) expect(cited.has(ref)).toBe(true);
    expect(isPlainJson(data)).toBe(true);
  });

  it("calls a bottle check only after more than the threshold in full days", async () => {
    const edge = await run({ stock: { lots: [], bottles: [bottle(1, 1, 1, "open", 400)] }, openings: [opened(1, daysAgo(3))] });
    expect(edge.data.bottles[0].state).toBe("recent");
    const past = await run({ stock: { lots: [], bottles: [bottle(1, 1, 1, "open", 400)] }, openings: [opened(1, new Date(Date.parse(OBSERVED) - 3 * 86_400_000 - 1).toISOString())] });
    expect(past.data.bottles[0].state).toBe("check");
  });

  it("says nothing was open at active places without reading openings, and cites it", async () => {
    const { data, evidence, ops, read } = await run({ stock: { lots: [lot(1, 1, 2)], bottles: [bottle(4, 1, 1, "sealed", 750)] } });
    expect(data.bottles).toEqual([]);
    expect(data.totals).toBeUndefined();
    expect(ops).toHaveLength(0);
    expect(read).toBe("empty");
    expect(evidence).toHaveLength(1);
  });

  it("refuses when access ended during the read, also when no bottle was seen", async () => {
    for (const seen of [stock, { lots: [], bottles: [] }]) await expect(run({ stock: seen, accessLost: true })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("counts whole days and orders to the microsecond", async () => {
    const asOf = "2026-06-15T10:00:00.123950Z";
    const at = (n: number, micros: string) => opened(n, `2026-06-12T10:00:00.${micros}Z`);
    const two = { observedAt: asOf, lots: [], bottles: [bottle(1, 1, 1, "open", 400), bottle(2, 1, 1, "open", 400), bottle(3, 1, 1, "open", 400)] };
    // All within one millisecond.
    const { data } = await run({ stock: two, openings: [at(1, "123900"), at(2, "123800"), at(3, "123990")] });
    expect(data.bottles.map((row) => [row.bottleId, row.daysOpen, row.state])).toEqual([[id(502), 3, "check"], [id(501), 3, "check"], [id(503), 2, "recent"]]);
  });

  it("cuts to the row cap, marks it truncated and drops the totals", async () => {
    const { data, truncated } = await run({ stock, openings: [opened(1, daysAgo(1)), opened(2, daysAgo(5)), opened(3, daysAgo(2))] }, context({ maxRows: 2 }));
    expect(data.bottles.map((row) => row.bottleId)).toEqual([id(502), id(503)]);
    expect(truncated).toBe(true);
    expect(data.totals).toBeUndefined();
  });

  it("refuses an opening nobody asked about, one that is missing, a foreign row and a failed read", async () => {
    const all = [opened(1, daysAgo(1)), opened(2, daysAgo(5)), opened(3, null)];
    await expect(run({ stock, openingRows: all })).resolves.toMatchObject({ read: "rows" });
    await expect(run({ stock, openingRows: [...all, opened(4, daysAgo(1))] })).rejects.toMatchObject({ code: "stock_changed" });
    await expect(run({ stock, openingRows: all.slice(1) })).rejects.toMatchObject({ code: "stock_changed" });
    await expect(run({ stock, openingRows: [...all.slice(1), { ...all[0], venueId: OTHER_VENUE }] })).rejects.toMatchObject({ code: "scope_mismatch" });
    await expect(run({ stock: { lots: [], bottles: [bottle(1, 1, 1, "open", 400, identity(1), { venueId: OTHER_VENUE })] } })).rejects.toMatchObject({ code: "scope_mismatch" });
    await expect(run({ stock, failOps: true })).rejects.toMatchObject({ code: "unavailable" });
  });

  it.each([[4, { count: 4 }], [null, { count: null }]])("says when bottles are at places it can't see (%s), also when none are open here", async (unseenCount, said) => {
    const { data, evidence, truncated } = await run({ stock, unseenCount });
    expect(data.uncountedBottles).toEqual(said);
    expect(data.totals).toMatchObject({ openBottles: 3 });
    expect(evidence.at(-1)).toMatchObject({ kind: "stock_read", label: expect.stringContaining("outside the places") });
    expect(truncated).toBe(true);
    const none = await run({ unseenCount });
    expect(none.data).toMatchObject({ bottles: [], uncountedBottles: said });
    expect(none).toMatchObject({ read: "empty", truncated: true });
    expect((await run({ stock })).data).not.toHaveProperty("uncountedBottles");
  });

  it("keeps the evidence within the ceiling, the uncounted bottles cited too", async () => {
    const many = { lots: [], bottles: Array.from({ length: TOOL_EVIDENCE_CEILING }, (_, n) => bottle(n + 1, 1, 1, "open", 400)) };
    const wide = context({ maxRows: 1_000 });
    const full = await run({ stock: many }, wide);
    expect(full.evidence.length).toBeLessThanOrEqual(TOOL_EVIDENCE_CEILING);
    const cited = await run({ stock: many, unseenCount: 2 }, wide);
    expect(cited.evidence.length).toBeLessThanOrEqual(TOOL_EVIDENCE_CEILING);
    expect(cited.evidence.at(-1)?.kind).toBe("stock_read");
    expect(cited.data.totals).toBeUndefined();
  });

  it("needs can_view_catalog and carries no money-shaped key", async () => {
    const registry = createReadToolRegistry(opsPorts().ports);
    await expect(registry.run(context({ capabilities: [] }), "open_bottle_age", {})).rejects.toMatchObject({ code: "forbidden" });
    await expect(registry.run(context(), "open_bottle_age", { extra: 1 })).rejects.toMatchObject({ code: "invalid_input" });
    const { data } = await run({ stock, openings: [opened(1, daysAgo(1))] });
    expect(JSON.stringify(data)).not.toMatch(/cost|price|amount|currency/i);
  });
});
