import { describe, expect, it } from "vitest";

import { createReadToolRegistry, createReadTools, ToolRefusal, TOOL_EVIDENCE_CEILING } from "./index";
import { context, fakePorts, id, isPlainJson, NOW, OTHER_VENUE } from "./fixtures.test-helper";
import type { LossesSummaryOutput } from "./losses-summary";
import { lossEntry, opsPorts, type OpsData } from "./ops-fakes.test-helper";

const run = async (data: OpsData, input: object = {}, ctx = context()) => {
  const { ports, ops } = opsPorts(data);
  const result = await createReadToolRegistry(ports).run(ctx, "losses_summary", input);
  return { ...result, data: result.data as LossesSummaryOutput, ops };
};

const totals = [
  { kind: "write_off" as const, reason: "broken", entries: 2, wholeBottles: 2, volumeMl: 1500 },
  { kind: "waste" as const, reason: null, entries: 1, wholeBottles: 0, volumeMl: 90 },
];

describe("losses_summary", () => {
  it("keeps the newest first when two entries differ only by microseconds", async () => {
    const entries = [lossEntry(1, { occurredAt: "2026-07-01T10:00:00.123900Z" }), lossEntry(2, { occurredAt: "2026-07-01T10:00:00.123100Z" })];
    const { data } = await run({ losses: { entries, entryCount: 2, totals, truncated: false } }, {});
    expect(data.entries.map((entry) => entry.eventId)).toEqual([id(1301), id(1302)]);
  });

  it("asks for the period ending now and cites every figure", async () => {
    const entries = [lossEntry(1), lossEntry(2, { kind: "waste", reason: null, wholeBottle: false, volumeMl: 90 })];
    const { data, evidence, truncated, read, ops } = await run({ losses: { entries, entryCount: 3, totals, truncated: true } }, { days: 7 });
    expect(ops[0].args[1]).toEqual({ from: new Date(NOW.getTime() - 7 * 86_400_000).toISOString(), to: NOW.toISOString(), limit: 50 });
    expect(data.entryCount).toBe(3);
    expect(data.entries.map((entry) => entry.eventId)).toEqual([id(1302), id(1301)]);
    expect(truncated).toBe(true);
    expect(read).toBe("rows");
    const cited = new Set(evidence.map((ref) => `${ref.kind}:${ref.id}`));
    for (const row of [...data.totals, ...data.entries]) for (const ref of row.evidenceIds) expect(cited.has(ref)).toBe(true);
    expect(isPlainJson(data)).toBe(true);
  });

  it("says empty for a quiet period and still cites the read", async () => {
    const { data, evidence, truncated, read } = await run({});
    expect(data).toMatchObject({ entryCount: 0, totals: [], entries: [] });
    expect(read).toBe("empty");
    expect(truncated).toBe(false);
    expect(evidence).toHaveLength(1);
  });

  it("never carries a money-shaped key, so a person without cost rights gets the same answer", async () => {
    const { data } = await run({ losses: { entries: [lossEntry(1)], entryCount: 1, totals: [totals[0]] } }, {}, context({ canSeeCost: false }));
    expect(JSON.stringify(data)).not.toMatch(/cost|price|amount|currency/i);
    const costly = await run({ losses: { entries: [lossEntry(1)], entryCount: 1, totals: [totals[0]] } }, {}, context({ canSeeCost: true }));
    expect(costly.data).toEqual(data);
  });

  it("says that a person typed a note, and never what it says", async () => {
    const entries = [lossEntry(1, { note: "Table 4 sent it back, call Ada on 555 0100" }), lossEntry(2, { note: "  \n " }), lossEntry(3, { note: null })];
    const { data, evidence } = await run({ losses: { entries, entryCount: 3, totals: [totals[0]] } });
    expect(data.entries.map((entry) => entry.hasNote)).toEqual([undefined, undefined, true]);
    expect(JSON.stringify({ data, evidence })).not.toMatch(/Table 4|Ada|555/);
  });

  it("is offered and run only with can_view_catalog", async () => {
    const registry = createReadToolRegistry(opsPorts().ports);
    expect(registry.list(context()).map((tool) => tool.name)).toContain("losses_summary");
    expect(registry.list(context({ capabilities: [] })).map((tool) => tool.name)).not.toContain("losses_summary");
    await expect(registry.run(context({ capabilities: [] }), "losses_summary", {})).rejects.toMatchObject({ code: "forbidden" });
  });

  it("is not registered without its port, and refuses a bad period", async () => {
    expect(createReadTools(fakePorts().ports).map((tool) => tool.name)).not.toContain("losses_summary");
    const registry = createReadToolRegistry(opsPorts().ports);
    for (const days of [0, 366, 1.5, "7"]) await expect(registry.run(context(), "losses_summary", { days })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(registry.run(context(), "losses_summary", { venueId: OTHER_VENUE })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("refuses a row from another venue and reports a failed read as unavailable", async () => {
    await expect(run({ losses: { entries: [lossEntry(1, { venueId: OTHER_VENUE })], entryCount: 1, totals: [totals[0]] } })).rejects.toBeInstanceOf(ToolRefusal);
    await expect(run({ failOps: true })).rejects.toMatchObject({ code: "unavailable" });
  });

  it("keeps entries and refs inside the evidence ceiling", async () => {
    const entries = Array.from({ length: 30 }, (_, n) => lossEntry(n % 18 + 1, { eventId: id(2000 + n) }));
    const { data, evidence } = await run({ losses: { entries, entryCount: 30, totals: [totals[0]] } }, {}, context({ maxRows: 10 }));
    expect(data.entries).toHaveLength(10);
    expect(evidence.length).toBeLessThanOrEqual(TOOL_EVIDENCE_CEILING);
    const many = Array.from({ length: TOOL_EVIDENCE_CEILING }, (_, n) => lossEntry(n % 18 + 1, { eventId: id(2000 + n) }));
    const wide = await run({ losses: { entries: many, entryCount: many.length, totals: [totals[0]] } }, {}, context({ maxRows: 1_000 }));
    expect(wide.evidence).toHaveLength(TOOL_EVIDENCE_CEILING);
    expect(wide.data.entries).toHaveLength(TOOL_EVIDENCE_CEILING - 2);
    expect(wide.truncated).toBe(true);
  });
});
