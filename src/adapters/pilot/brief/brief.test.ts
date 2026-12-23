// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveReconciliationView } from "../reconciliation";
import { PurchasingReadError } from "../purchasing/pages";
import { FAKE_BUSINESS_B, FAKE_VENUE_B1 } from "@/test/fixtures/pilot-scope-client";
import { readBrief, SOURCE_READ_MS } from ".";
import { readLastCount } from "./last-count";
import { COUNT_LIST, countProposal, countSession, id, located, openEvent, SCOPE, sealedLot, venueClient, type Row } from "./venue-rows.test-helper";

const mock = vi.hoisted(() => ({ summary: vi.fn(), variance: vi.fn(), runningLow: vi.fn() }));
vi.mock("../stock-query", () => ({ readStockSummary: mock.summary }));
vi.mock("../reconciliation", () => ({ readLiveReconciliationWindow: mock.variance }));
vi.mock("./running-low", () => ({ readRunningLow: mock.runningLow }));

const NOW = () => new Date("2026-12-22T18:00:00.000Z");
const ALL = { reconcilePos: true, service: true, count: true, stockLevels: true };
const observation = { startedAt: "2026-12-22T17:59:58.000Z", completedAt: "2026-12-22T17:59:59.000Z", consistency: "multiquery" as const };

const available = (n: number, unexplained: number, extra: Row = {}) => ({
  status: "available", packageId: id(n), wineId: id(n), label: `Wine ${n}`, counted: 500, unexplained,
  count: { countedAt: "2026-12-14T23:00:00.000000Z" },
  window: { openingAt: "2026-12-07T23:00:00.000000Z", cutoff: "2026-12-14T23:00:00.000000Z", openingBasis: "count", openingSessionIds: [id(300)], closingSessionIds: [id(301)] },
  ...extra,
});
const view = (overrides: Row = {}) => ({
  status: "available", posIncluded: true, windowSource: "count_sessions", cutoff: "2026-12-14T23:00:00.000000Z",
  inputSha256: "a".repeat(64), packages: [available(50, -200)], ...overrides,
}) as unknown as LiveReconciliationView;

function venue(options: Parameters<typeof venueClient>[1] = {}, tables: Record<string, Row[]> = {}) {
  return venueClient({
    physical_stock_events: [openEvent(1, 101, "2026-12-10T20:00:00Z"), openEvent(2, 102, "2026-12-22T12:00:00Z")],
    pilot_count_sessions: [countSession(301, "2026-12-14T23:00:00Z")],
    pilot_count_reconciliations: [{ session_id: id(301) }],
    ...tables,
  }, options);
}

afterEach(() => { vi.useRealTimers(); });

beforeEach(() => {
  vi.resetAllMocks();
  mock.summary.mockResolvedValue({ bottles: [located(101, "open", 300), located(102, "open", 300), located(103, "open", 0), located(104, "closed", 0)], lots: [sealedLot(6)], observation });
  mock.variance.mockResolvedValue(view());
  mock.runningLow.mockResolvedValue(null);
});

describe("readBrief", () => {
  it("gives one card per kind in a fixed order, and the same answer twice", async () => {
    const { client } = venue();
    const brief = await readBrief(client, SCOPE, ALL, NOW);
    expect(brief.cards.map((card) => card.kind)).toEqual(["variance", "open_too_long", "count_overdue"]);
    expect(brief.cards[1].evidence.map((item) => item.subjectId)).toEqual([id(101)]);
    expect(brief.cards[1].evidence[0].label).toBe("Sample Estate · Hill Red · 2019 · 750 ml");
    expect(brief.sources).toEqual({ variance: "ready", open_too_long: "ready", running_low: "ready", count_overdue: "ready" });
    expect(await readBrief(client, SCOPE, ALL, NOW)).toEqual(brief);
    expect(mock.variance).toHaveBeenCalledWith(client, SCOPE, { includePos: true }, NOW);
  });

  it("never reads what this person's role leaves out", async () => {
    const { client, calls } = venue();
    const brief = await readBrief(client, SCOPE, { reconcilePos: false, service: false, count: false, stockLevels: false }, NOW);
    expect(brief.cards).toEqual([]);
    expect(brief.sources).toEqual({ variance: "not_permitted", open_too_long: "not_permitted", running_low: "not_permitted", count_overdue: "not_permitted" });
    expect(mock.variance).not.toHaveBeenCalled();
    expect(mock.summary).not.toHaveBeenCalled();
    expect(mock.runningLow).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("puts wines running low before the count date, and says when their stock isn't known", async () => {
    const low = { ...(await readBrief(venue().client, SCOPE, ALL, NOW)).cards[1], key: "running_low:one", kind: "running_low" };
    mock.runningLow.mockResolvedValue(low);
    const brief = await readBrief(venue().client, SCOPE, ALL, NOW);
    expect(brief.cards.map((card) => card.kind)).toEqual(["variance", "open_too_long", "running_low", "count_overdue"]);
    expect(brief.sources.running_low).toBe("ready");

    mock.runningLow.mockResolvedValue("inconclusive");
    const unknown = await readBrief(venue().client, SCOPE, ALL, NOW);
    expect(unknown.sources.running_low).toBe("inconclusive");
    expect(unknown.cards.map((card) => card.kind)).toEqual(["variance", "open_too_long", "count_overdue"]);
  });

  it("reports only the failed source and keeps the others", async () => {
    mock.variance.mockRejectedValue(new Error("down"));
    let brief = await readBrief(venue().client, SCOPE, ALL, NOW);
    expect(brief.sources).toEqual({ variance: "unavailable", open_too_long: "ready", running_low: "ready", count_overdue: "ready" });
    expect(brief.cards.map((card) => card.kind)).toEqual(["open_too_long", "count_overdue"]);

    mock.variance.mockResolvedValue(view());
    brief = await readBrief(venue({ failing: ["physical_stock_events"] }).client, SCOPE, ALL, NOW);
    expect(brief.sources.open_too_long).toBe("unavailable");
    expect(brief.cards.map((card) => card.kind)).toEqual(["variance", "count_overdue"]);

    brief = await readBrief(venue({ failing: ["pilot_count_reconciliations"] }).client, SCOPE, ALL, NOW);
    expect(brief.sources.count_overdue).toBe("unavailable");
    expect(brief.cards.map((card) => card.kind)).toEqual(["variance", "open_too_long"]);

    // The count date does not need the stock list, so losing the list costs one card, not two.
    mock.summary.mockRejectedValue(new Error("down"));
    brief = await readBrief(venue().client, SCOPE, ALL, NOW);
    expect(brief.sources).toEqual({ variance: "ready", open_too_long: "unavailable", running_low: "ready", count_overdue: "ready" });
  });

  it("says that a venue has too many records, which another try can't change", async () => {
    mock.runningLow.mockRejectedValue(new PurchasingReadError("row_limit"));
    mock.summary.mockRejectedValue(new Error("stock_projection_too_large"));
    let brief = await readBrief(venue().client, SCOPE, ALL, NOW);
    expect(brief.sources).toEqual({ variance: "ready", open_too_long: "limit_reached", running_low: "limit_reached", count_overdue: "ready" });

    mock.runningLow.mockRejectedValue(new PurchasingReadError("records_changed"));
    mock.summary.mockResolvedValue({ bottles: [located(101, "open", 300)], lots: [], observation });
    const openings = Array.from({ length: 10_001 }, (_, n) => openEvent(1000 + n, 101, "2026-12-10T20:00:00Z"));
    brief = await readBrief(venue({}, { physical_stock_events: openings }).client, SCOPE, ALL, NOW);
    expect(brief.sources).toMatchObject({ open_too_long: "limit_reached", running_low: "unavailable" });
  });

  it.each([
    ["the comparison is unavailable", "inconclusive", { status: "unavailable", inputSha256: null, packages: [] }],
    ["there is no count yet", "ready", { windowSource: "empty", inputSha256: null, packages: [] }],
    ["sales were left out", "inconclusive", { posIncluded: false }],
    ["nothing was compared", "inconclusive", { inputSha256: null }],
    ["the only wine is unavailable", "inconclusive", { status: "partial", packages: [{ status: "unavailable", packageId: id(50), counted: null, unexplained: null, count: null }] }],
  ])("gives no variance card, and no zero gap, when %s", async (_name, state, overrides) => {
    mock.variance.mockResolvedValue(view(overrides));
    const brief = await readBrief(venue().client, SCOPE, ALL, NOW);
    expect(brief.sources.variance).toBe(state);
    expect(brief.cards.some((card) => card.kind === "variance")).toBe(false);
  });

  it("refuses a difference that does not name the counts it was measured between", async () => {
    mock.variance.mockResolvedValue(view({ packages: [available(50, -200, { window: undefined })] }));
    const brief = await readBrief(venue().client, SCOPE, ALL, NOW);
    expect(brief.sources).toEqual({ variance: "unavailable", open_too_long: "ready", running_low: "ready", count_overdue: "ready" });
    expect(brief.cards.map((card) => card.kind)).toEqual(["open_too_long", "count_overdue"]);
  });

  it("gives up on a source that hangs and still answers with the others", async () => {
    vi.useFakeTimers();
    mock.variance.mockReturnValue(new Promise(() => undefined));
    const failures: unknown[] = [];
    const reading = readBrief(venue().client, SCOPE, ALL, NOW, (error) => failures.push(error));
    await vi.advanceTimersByTimeAsync(SOURCE_READ_MS);
    const brief = await reading;
    expect(brief.sources).toEqual({ variance: "unavailable", open_too_long: "ready", running_low: "ready", count_overdue: "ready" });
    expect(brief.cards.map((card) => card.kind)).toEqual(["open_too_long", "count_overdue"]);
    expect(failures).toMatchObject([{ name: "TimeoutError" }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("dates each gap by its own count when wines were counted at different times", async () => {
    const window = { openingAt: null, cutoff: "2026-12-12T23:00:00.000000Z", openingBasis: "first_delivery", openingSessionIds: [], closingSessionIds: [id(302)] };
    mock.variance.mockResolvedValue(view({ status: "partial", packages: [available(50, -200), available(51, 90, { window, count: { countedAt: window.cutoff } })] }));
    const [card] = (await readBrief(venue().client, SCOPE, ALL, NOW)).cards;
    expect(card.evidence.map((item) => item.at.time)).toEqual(["2026-12-14T23:00:00.000000Z", "2026-12-12T23:00:00.000000Z"]);
  });

  it("asks for a first count where stock exists and none was ever saved", async () => {
    const brief = await readBrief(venue({}, { pilot_count_reconciliations: [] }).client, SCOPE, ALL, NOW);
    expect(brief.cards.at(-1)?.evidence[0].detail).toBe("6 sealed bottles and 2 open bottles");
    expect(mock.summary).toHaveBeenCalledTimes(1);
  });

  it("looks past an undone count to the count before it, or to none", async () => {
    const wrongAndUndo = [countSession(302, "2026-12-21T20:00:00Z"), countSession(303, "2026-12-21T20:05:00Z")];
    const list = { [COUNT_LIST]: [countProposal(302, 303)] };
    const older = await readBrief(venue({}, {
      ...list, pilot_count_sessions: [countSession(301, "2026-11-22T18:00:00Z"), ...wrongAndUndo],
      pilot_count_reconciliations: [301, 302, 303].map((n) => ({ session_id: id(n) })),
    }).client, SCOPE, ALL, NOW);
    expect(older.cards.at(-1)).toMatchObject({ kind: "count_overdue", title: "Last count was 30 days ago" });

    const never = await readBrief(venue({}, {
      ...list, pilot_count_sessions: wrongAndUndo, pilot_count_reconciliations: [302, 303].map((n) => ({ session_id: id(n) })),
    }).client, SCOPE, ALL, NOW);
    expect(never.cards.at(-1)).toMatchObject({ kind: "count_overdue", title: "This stock has never been counted" });
  });
});

describe("readLastCount", () => {
  it("takes the newest saved count and passes over ones that were only started", async () => {
    const started = Array.from({ length: 130 }, (_, n) => countSession(400 + n, "2026-12-20T00:00:00Z"));
    const { client } = venueClient({
      pilot_count_sessions: [countSession(301, "2026-12-01T00:00:00Z"), ...started, countSession(302, "2026-12-05T00:00:00Z")],
      pilot_count_reconciliations: [{ session_id: id(301) }, { session_id: id(302) }],
    });
    expect(await readLastCount(client, SCOPE)).toEqual({ sessionId: id(302), countedAt: "2026-12-05T00:00:00Z" });
  });

  describe("when it can't be sure which counts were undone", () => {
    const tables = (list: Row[], grants?: Row[]) => ({
      pilot_count_sessions: [countSession(301, "2026-12-01T00:00:00Z")], pilot_count_reconciliations: [{ session_id: id(301) }],
      [COUNT_LIST]: list, ...(grants ? { scope_grants: grants } : {}),
    });
    const others = Array.from({ length: 99 }, (_, n) => countProposal(1000 + n));

    it("trusts a full list only for a count it shows as standing", async () => {
      await expect(readLastCount(venueClient(tables([...others, countProposal(1099)])).client, SCOPE)).rejects.toThrow("last_count_undo_unknown");
      expect(await readLastCount(venueClient(tables([...others, countProposal(301)])).client, SCOPE)).toMatchObject({ sessionId: id(301) });
      expect(await readLastCount(venueClient(tables(others)).client, SCOPE)).toMatchObject({ sessionId: id(301) });
    });

    it("gives no date when the list fails or this person may not see it", async () => {
      await expect(readLastCount(venueClient(tables([]), { failing: [COUNT_LIST] }).client, SCOPE)).rejects.toThrow();
      await expect(readLastCount(venueClient(tables([], [])).client, SCOPE)).rejects.toThrow();
    });
  });

  it("never uses another business's or venue's count", async () => {
    const foreign = [countSession(301, "2026-12-20T00:00:00Z", { owner_tenant_id: FAKE_BUSINESS_B }), countSession(302, "2026-12-20T00:00:00Z", { venue_id: FAKE_VENUE_B1 })];
    const tables = { pilot_count_sessions: foreign, pilot_count_reconciliations: [{ session_id: id(301) }, { session_id: id(302) }] };
    expect(await readLastCount(venueClient(tables).client, SCOPE)).toBeNull();
    await expect(readLastCount(venueClient(tables, { ignoreFilters: true }).client, SCOPE)).rejects.toThrow("last_count_scope_mismatch");
  });
});
