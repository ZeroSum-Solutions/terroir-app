import { beforeEach, describe, expect, it, vi } from "vitest";

import { EXPLAIN_VARIANCE_TOOL, runSafely, type ToolContext } from "@/domains/agents/tools";
import {
  readLiveReconciliationWindow,
  ReconciliationReadError,
  type LiveReconciliationView,
} from "@/adapters/pilot/reconciliation";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { createAgentReadToolRegistry, createAgentToolPorts } from "./index";

vi.mock("@/adapters/pilot/reconciliation", async (orig) => ({
  ...(await orig<object>()),
  readLiveReconciliationWindow: vi.fn(),
}));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NOW = () => new Date("2026-12-20T23:35:00.000Z");
const OPEN_AT = "2026-12-20T16:00:00.000000Z";
const CLOSE_AT = "2026-12-20T23:30:00.000000Z";
const FAKE_CLIENT = {} as ReceivingDb;

function makeContext(capabilities = ["can_view_catalog", "can_reconcile_pos"]): ToolContext {
  return {
    version: 1,
    actor: { userId: id(10), memberId: id(11), role: "staff", capabilities, grantRevision: "g1" },
    place: { businessId: id(1), venueId: id(2), timezone: "UTC" },
    screen: { route: "/pilot/count" },
    conversation: { id: id(12), turn: 1 },
    limits: { maxToolCalls: 6, maxRows: 50, canSeeCost: false },
    policyRevision: "p1",
  };
}

function sampleView(overrides: Partial<LiveReconciliationView> = {}): LiveReconciliationView {
  return {
    status: "available",
    isSyntheticDemo: false,
    posIncluded: true,
    windowSource: "count_sessions",
    scope: { actorId: id(11), tenantId: id(1), venueId: id(2) },
    openingAt: OPEN_AT,
    cutoff: CLOSE_AT,
    inputSha256: "b".repeat(64),
    packages: [{
      status: "available",
      packageId: id(201),
      wineId: id(101),
      label: "Domaine Test · Pinot · 2021 · 750 ml",
      vintageYear: 2021,
      packageVolumeMl: 750,
      openingMl: 7500,
      expected: 6750,
      physicalMl: 6000,
      counted: 4500,
      variance: -2250,
      attributed: -1500,
      unexplained: -750,
      linkedCount: 1,
      effectsCount: 4,
      candidates: [
        { kind: "unmatched_pour", label: "Unlinked pour", attributedMl: -750, evidenceIds: [id(302)], citations: [] },
      ],
      citations: [
        { id: id(302), kind: "event", label: "Physical pour", occurredAt: "2026-12-20T19:30:00Z", detail: "750 ml", href: "/pilot/x" },
      ],
      count: { sessionId: id(401), countedAt: CLOSE_AT, sealedPackageCount: 6, openMl: 0, eventIds: [id(311)] },
    }],
    unmappedCount: 0,
    exceptions: [],
    result: null,
    ...overrides,
  };
}

beforeEach(() => vi.mocked(readLiveReconciliationWindow).mockReset());

describe("variance-port & agent registry wiring", () => {
  it("wires explain_variance into createAgentReadToolRegistry and maps LiveReconciliationView end to end", async () => {
    vi.mocked(readLiveReconciliationWindow).mockResolvedValue(sampleView());
    const registry = createAgentReadToolRegistry(FAKE_CLIENT, NOW);
    const ctx = makeContext();

    expect(registry.list(ctx).map((t) => t.name)).toContain(EXPLAIN_VARIANCE_TOOL);
    const result = await registry.run(ctx, EXPLAIN_VARIANCE_TOOL, {});
    expect(vi.mocked(readLiveReconciliationWindow)).toHaveBeenCalledWith(
      FAKE_CLIENT,
      { actorId: id(11), tenantId: id(1), venueId: id(2) },
      { packageId: undefined, openingAt: undefined, cutoff: undefined, includePos: true },
      NOW,
    );
    expect(result.data).toMatchObject({
      status: "available",
      posIncluded: true,
      packages: [{ expectedMl: 6750, countedMl: 4500, varianceMl: -2250, attributedMl: -1500, unexplainedMl: -750 }],
    });
  });

  it("labels a wine compared between other counts than the stated window, and only that wine", async () => {
    const [pkg] = sampleView().packages;
    const window = { openingBasis: "count" as const, openingSessionIds: [], closingSessionIds: [id(401)] };
    vi.mocked(readLiveReconciliationWindow).mockResolvedValue(sampleView({ packages: [
      { ...pkg, window: { ...window, openingAt: OPEN_AT, cutoff: CLOSE_AT } },
      { ...pkg, packageId: id(202), window: { ...window, openingAt: OPEN_AT, cutoff: "2026-12-20T22:45:00.000000Z" } },
    ] }));
    const ports = createAgentToolPorts(FAKE_CLIENT, NOW);
    const read = await ports.variance!.readVariance({ businessId: id(1), venueId: id(2), actorId: id(11), actorUserId: id(10) }, { includePos: true });
    expect(read.packages.map((row) => row.label)).toEqual([
      pkg.label, `${pkg.label} (counted 2026-12-20 16:00 UTC to 2026-12-20 22:45 UTC)`,
    ]);
  });

  it("says a wine had no stock at the opening instead of claiming it was counted then, and names a delivery left out", async () => {
    const [pkg] = sampleView().packages;
    const window = { openingAt: OPEN_AT, cutoff: CLOSE_AT, openingSessionIds: [], closingSessionIds: [id(401)] };
    vi.mocked(readLiveReconciliationWindow).mockResolvedValue(sampleView({ packages: [
      { ...pkg, window: { ...window, openingBasis: "first_delivery" } },
      { ...pkg, packageId: id(202), note: "A delivery came later.", window: { ...window, openingBasis: "count" } },
    ] }));
    const ports = createAgentToolPorts(FAKE_CLIENT, NOW);
    const read = await ports.variance!.readVariance({ businessId: id(1), venueId: id(2), actorId: id(11), actorUserId: id(10) }, { includePos: true });
    expect(read.packages.map((row) => row.label)).toEqual([
      `${pkg.label} (no stock at 2026-12-20 16:00 UTC, then counted 2026-12-20 23:30 UTC)`,
      `${pkg.label} (a later delivery is not counted yet)`,
    ]);
  });

  it("passes a wine nobody has counted through as null, not zero", async () => {
    const { packageId, wineId, label, vintageYear, packageVolumeMl } = sampleView().packages[0];
    vi.mocked(readLiveReconciliationWindow).mockResolvedValue(sampleView({ status: "partial", packages: [{
      status: "unavailable", packageId, wineId, label, vintageYear, packageVolumeMl,
      expected: null, counted: null, variance: null, attributed: null, unexplained: null, reason: "incomplete_history",
      message: "No count has covered it.", evidenceIds: [], citations: [], count: null,
      window: { openingAt: null, cutoff: CLOSE_AT, openingBasis: "none", openingSessionIds: [], closingSessionIds: [] },
    }] }));
    const result = await createAgentReadToolRegistry(FAKE_CLIENT, NOW).run(makeContext(), EXPLAIN_VARIANCE_TOOL, {});
    expect(result.data).toMatchObject({ status: "partial", packages: [{ status: "unavailable", label, countedMl: null, varianceMl: null }] });
  });

  it("caches repeated identical scope+query calls within one turn", async () => {
    vi.mocked(readLiveReconciliationWindow).mockResolvedValue(sampleView());
    const ports = createAgentToolPorts(FAKE_CLIENT, NOW);
    const scope = { businessId: id(1), venueId: id(2), actorId: id(11), actorUserId: id(10) };
    const first = await ports.variance!.readVariance(scope, { includePos: true });
    const second = await ports.variance!.readVariance(scope, { includePos: true });
    expect(first).toBe(second);
    expect(vi.mocked(readLiveReconciliationWindow)).toHaveBeenCalledTimes(1);
  });

  it("turns ReconciliationReadError into unavailable refusal and passes includePos: false without POS grant", async () => {
    vi.mocked(readLiveReconciliationWindow).mockResolvedValueOnce(sampleView({
      status: "unavailable",
      posIncluded: false,
      unavailableReason: "POS access missing.",
      packages: [],
    }));
    const registry = createAgentReadToolRegistry(FAKE_CLIENT, NOW);
    const noPos = await registry.run(makeContext(["can_view_catalog"]), EXPLAIN_VARIANCE_TOOL, {});
    expect(noPos.data).toMatchObject({ status: "unavailable", posIncluded: false });
    expect(vi.mocked(readLiveReconciliationWindow)).toHaveBeenCalledWith(
      FAKE_CLIENT,
      expect.anything(),
      expect.objectContaining({ includePos: false }),
      NOW,
    );

    vi.mocked(readLiveReconciliationWindow).mockRejectedValueOnce(new ReconciliationReadError("reconciliation_read_unavailable"));
    expect(await runSafely(createAgentReadToolRegistry(FAKE_CLIENT, NOW), makeContext(), EXPLAIN_VARIANCE_TOOL, {}))
      .toEqual({ ok: false, code: "unavailable" });
  });
});
