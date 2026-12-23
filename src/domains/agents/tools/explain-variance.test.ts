import { describe, expect, it, vi } from "vitest";

import {
  createReadToolRegistry,
  EXPLAIN_VARIANCE_TOOL,
  runSafely,
  TOOL_EVIDENCE_CEILING,
  type VarianceReadPort,
  type VarianceSnapshot,
} from "./index";
import { BUSINESS, context, fakePorts, id, isPlainJson, OBSERVED, OTHER_BUSINESS, OTHER_VENUE, VENUE } from "./fixtures.test-helper";

const OPEN_AT = "2026-12-20T16:00:00.000000Z";
const CLOSE_AT = "2026-12-20T23:30:00.000000Z";

function shortageSnapshot(overrides: Partial<VarianceSnapshot> = {}): VarianceSnapshot {
  return {
    businessId: BUSINESS,
    venueId: VENUE,
    status: "available",
    posIncluded: true,
    openingAt: OPEN_AT,
    cutoff: CLOSE_AT,
    observedAt: OBSERVED,
    unmappedCount: 0,
    packages: [{
      status: "available",
      businessId: BUSINESS,
      venueId: VENUE,
      packageId: id(201),
      wineId: id(101),
      label: "Domaine Test · Reserve Pinot · 2021 · 750 ml",
      vintageYear: 2021,
      packageVolumeMl: 750,
      openingMl: 7500,
      expectedMl: 6750,
      countedMl: 4500,
      varianceMl: -2250,
      attributedMl: -1500,
      unexplainedMl: -750,
      linkedCount: 1,
      candidates: [
        { kind: "unmatched_pour", label: "Unlinked pour", attributedMl: -750, evidenceIds: [id(302)] },
        { kind: "void_or_refund", label: "Void or refund", attributedMl: -750, evidenceIds: [id(202)] },
      ],
      citations: [
        { id: id(201), kind: "observation", label: "POS sale · sale-1", occurredAt: "2026-12-20T18:11:00Z", detail: "750 ml" },
        { id: id(301), kind: "event", label: "Physical pour", occurredAt: "2026-12-20T18:10:00Z", detail: "750 ml" },
        { id: id(401), kind: "link", label: "Sale-to-pour link", occurredAt: "2026-12-20T18:12:00Z", detail: "counted once" },
        { id: id(302), kind: "event", label: "Unlinked pour", occurredAt: "2026-12-20T19:30:00Z", detail: "750 ml" },
        { id: id(202), kind: "observation", label: "POS void · void-2", occurredAt: "2026-12-20T20:15:00Z", detail: "750 ml" },
        { id: id(311), kind: "count", label: "Closing count", occurredAt: CLOSE_AT, detail: "6 sealed + 0 ml open" },
      ],
    }],
    ...overrides,
  };
}

const manyWines = (names: string[]) => shortageSnapshot({ packages: names.map((name, n) => ({ ...shortageSnapshot().packages[0], packageId: id(600 + n), label: `Domaine Test · ${name} · 2021 · 750 ml` })) });

function makeRegistry(snapshot: VarianceSnapshot | (() => Promise<VarianceSnapshot>) = shortageSnapshot()) {
  const readVariance = vi.fn(async () => (typeof snapshot === "function" ? snapshot() : snapshot));
  const variance: VarianceReadPort = { readVariance };
  const registry = createReadToolRegistry({ ...fakePorts().ports, variance });
  return { registry, readVariance };
}

describe("explain_variance tool", () => {
  it("registers in the read tool registry and returns grounded -2,250 ml shortage figures with citations", async () => {
    const { registry, readVariance } = makeRegistry();
    const ctx = context({ capabilities: ["can_view_catalog", "can_reconcile_pos"] });
    expect(registry.list(ctx).map((t) => t.name)).toContain(EXPLAIN_VARIANCE_TOOL);

    const result = await registry.run(ctx, EXPLAIN_VARIANCE_TOOL, {});
    expect(readVariance).toHaveBeenCalledWith(
      { businessId: BUSINESS, venueId: VENUE, actorId: id(11), actorUserId: id(10) },
      { packageId: undefined, openingAt: undefined, cutoff: undefined, includePos: true },
    );
    expect(result.truncated).toBe(false);
    expect(result.read).toBe("rows");
    expect(isPlainJson(result)).toBe(true);
    expect(result.data).toMatchObject({
      status: "available",
      posIncluded: true,
      openingAt: OPEN_AT,
      cutoff: CLOSE_AT,
      packages: [{
        status: "available",
        expectedMl: 6750,
        countedMl: 4500,
        varianceMl: -2250,
        attributedMl: -1500,
        unexplainedMl: -750,
        linkedCount: 1,
      }],
    });
    expect(result.evidence.length).toBeGreaterThanOrEqual(2);
  });

  it("gives the wines that were asked about before the rows are cut", async () => {
    const { registry } = makeRegistry(manyWines(["Aligoté", "Barolo", "Rosé Brut", "Zinfandel"]));
    const ctx = { ...context(), limits: { ...context().limits, maxRows: 2 } };
    const labels = async (input: object) => ((await registry.run(ctx, EXPLAIN_VARIANCE_TOOL, input)).data as { packages: { label: string }[] }).packages.map(({ label }) => label.split(" · ")[1]);
    expect(await labels({})).toEqual(["Aligoté", "Barolo"]);
    expect(await labels({ wine: "zinfandel" })).toEqual(["Zinfandel", "Aligoté"]);
    expect(await labels({ wine: "rose zinfandel" })).toEqual(["Rosé Brut", "Zinfandel"]);
  });

  it("degrades POS details when actor lacks can_reconcile_pos", async () => {
    const degraded = shortageSnapshot({
      status: "unavailable",
      posIncluded: false,
      unavailableReason: "POS reconciliation access is not assigned.",
      unmappedCount: 4,
      packages: [{
        status: "unavailable",
        businessId: BUSINESS,
        venueId: VENUE,
        packageId: id(201),
        wineId: id(101),
        label: "Domaine Test · Reserve Pinot · 2021 · 750 ml",
        vintageYear: 2021,
        packageVolumeMl: 750,
        countedMl: 4500,
        reason: "incomplete_history",
        message: "POS reconciliation access is not assigned.",
        citations: [
          { id: id(201), kind: "observation", label: "SECRET POS SALE", occurredAt: OPEN_AT, detail: "750 ml" },
          { id: id(311), kind: "count", label: "Closing count", occurredAt: CLOSE_AT, detail: "6 sealed" },
        ],
      }],
    });
    const { registry, readVariance } = makeRegistry(degraded);
    const result = await registry.run(context({ capabilities: ["can_view_catalog"] }), EXPLAIN_VARIANCE_TOOL, {});
    expect(readVariance).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ includePos: false }));
    expect(result.data).toMatchObject({
      status: "unavailable",
      posIncluded: false,
      unmappedCount: 0,
      packages: [{ status: "unavailable", expectedMl: null, countedMl: 4500, attributedMl: null, unexplainedMl: null }],
    });
    expect(JSON.stringify(result)).not.toContain("SECRET POS SALE");
  });

  it("refuses missing capability, cross-tenant scope leaks, bad window inputs, and port faults", async () => {
    const { registry, readVariance } = makeRegistry();
    expect(await runSafely(registry, context({ capabilities: [] }), EXPLAIN_VARIANCE_TOOL, {})).toEqual({ ok: false, code: "forbidden" });
    expect(await runSafely(registry, context(), EXPLAIN_VARIANCE_TOOL, { venueId: OTHER_VENUE })).toEqual({ ok: false, code: "invalid_input" });
    expect(await runSafely(registry, context(), EXPLAIN_VARIANCE_TOOL, { businessId: OTHER_BUSINESS })).toEqual({ ok: false, code: "invalid_input" });
    expect(await runSafely(registry, context(), EXPLAIN_VARIANCE_TOOL, { openingAt: CLOSE_AT, cutoff: OPEN_AT })).toEqual({ ok: false, code: "invalid_input" });
    expect(readVariance).not.toHaveBeenCalled();

    const foreign = makeRegistry(shortageSnapshot({ venueId: OTHER_VENUE }));
    expect(await runSafely(foreign.registry, context(), EXPLAIN_VARIANCE_TOOL, {})).toEqual({ ok: false, code: "scope_mismatch" });

    const failing = makeRegistry(async () => { throw new Error("db down"); });
    expect(await runSafely(failing.registry, context(), EXPLAIN_VARIANCE_TOOL, {})).toEqual({ ok: false, code: "unavailable" });
  });

  it("bounds packages to maxRows and enforces TOOL_EVIDENCE_CEILING with truncated: true", async () => {
    const many = Array.from({ length: 15 }, (_, i) => ({
      ...shortageSnapshot().packages[0],
      packageId: id(300 + i),
      label: `Wine ${String(i).padStart(2, "0")}`,
    }));
    const { registry } = makeRegistry(shortageSnapshot({ packages: many }));
    const res = await registry.run(context({ capabilities: ["can_view_catalog", "can_reconcile_pos"], maxRows: 5 }), EXPLAIN_VARIANCE_TOOL, {});
    expect(res.truncated).toBe(true);
    expect((res.data as { packages: unknown[] }).packages).toHaveLength(5);
    expect(res.evidence.length).toBeLessThanOrEqual(TOOL_EVIDENCE_CEILING);
  });

  it("lists what accounts for part of the gap first, and says how much the rest accounts for", async () => {
    const pour = (n: number, attributedMl: number) => ({ kind: "unmatched_pour", label: "Unlinked pour", attributedMl, evidenceIds: [id(400 + n)] });
    const row = { ...shortageSnapshot().packages[0], candidates: [pour(0, 0), ...Array.from({ length: 12 }, (_, n) => pour(n + 1, -100))] } as VarianceSnapshot["packages"][number];
    const res = await makeRegistry(shortageSnapshot({ packages: [row] })).registry.run(context({ capabilities: ["can_view_catalog", "can_reconcile_pos"] }), EXPLAIN_VARIANCE_TOOL, {});
    const [shown] = (res.data as { packages: { candidates: { attributedMl: number }[]; otherCandidates?: unknown }[] }).packages;
    expect(shown.candidates.map((item) => item.attributedMl)).toEqual(Array(10).fill(-100));
    expect(shown.otherCandidates).toEqual({ count: 2, attributedMl: -200 });
    expect(res.truncated).toBe(true);
  });
});
