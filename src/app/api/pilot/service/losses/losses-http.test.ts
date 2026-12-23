import { beforeEach, describe, expect, it, vi } from "vitest";
import { id, scope } from "@/domains/custody/fixtures.test-helper";
import { getLosses } from "./losses-http";

const mocks = vi.hoisted(() => ({ resolve: vi.fn(), rpc: vi.fn(), note: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/observability/note-failure", () => ({ noteFailure: mocks.note }));
vi.mock("@/lib/pilot/scope-context", () => ({ NO_STORE: { "Cache-Control": "no-store" },
  pilotJson: (message: string, status: number) => Response.json({ message }, { status, headers: { "Cache-Control": "no-store" } }), resolvePilotScope: mocks.resolve }));
const from = "2026-10-14T00:00:00.000Z", to = "2026-10-15T00:00:00.000Z";
const resolved = { kind: "resolved", actorUserId: id(90), actorId: scope.actorId,
  context: { businessId: scope.tenantId, venueId: scope.venueId, businessName: "A", venueName: "A" } };
const get = (query: string) => getLosses(new Request(`http://localhost/api/pilot/service/losses?businessId=${scope.tenantId}&venueId=${scope.venueId}${query}`));
const good = `&from=${from}&to=${to}`;
beforeEach(() => {
  vi.clearAllMocks(); mocks.resolve.mockReset(); mocks.rpc.mockReset(); mocks.resolve.mockResolvedValue(resolved);
  mocks.rpc.mockResolvedValue({ data: { version: 1, kind: "losses", tenantId: scope.tenantId, venueId: scope.venueId, from, to, entryCount: 0, totals: [], entries: [] }, error: null });
});
describe("losses for a period", () => {
  it("reads the caller's own venue and period, uncached", async () => {
    const response = await get(good); expect(response.status).toBe(200); expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ actorUserId: id(90), scope, entryCount: 0, truncated: false });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("pilot_read_losses", { p_tenant_id: scope.tenantId, p_venue_id: scope.venueId, p_from: from, p_to: to, p_limit: 200 });
  });
  it.each([["no dates", ""], ["no end", `&from=${from}`], ["two starts", `${good}&from=${from}`], ["words", "&from=yesterday&to=today"], ["a day without a time zone", "&from=2026-10-14&to=2026-10-15"],
    ["backwards", `&from=${to}&to=${from}`], ["too long", `&from=2024-01-01T00:00:00Z&to=${to}`], ["a bad limit", `${good}&limit=9999`], ["no limit at all", `${good}&limit=0`]])("answers 400 for %s without reading", async (_name, query) => {
    expect((await get(query)).status).toBe(400); expect(mocks.rpc).not.toHaveBeenCalled(); expect(mocks.note).not.toHaveBeenCalled();
  });
  it("passes a limit on, and says what is wrong with one it can't take", async () => {
    expect((await get(`${good}&limit=50`)).status).toBe(200); expect(mocks.rpc.mock.calls[0][1]).toMatchObject({ p_limit: 50 });
    for (const limit of ["501", "0", "1.5", "50&limit=60"]) { const response = await get(`${good}&limit=${limit}`); expect(response.status).toBe(400); expect(await response.json()).toMatchObject({ message: "Ask for between 1 and 500 entries." }); }
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });
  it("takes exactly 400 days and not a microsecond more, in at most six digits", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "LOSSES_DENIED" } });
    expect((await get("&from=2026-01-01T00:00:00Z&to=2027-02-05T00:00:00Z")).status).toBe(403);
    for (const range of ["&from=2026-01-01T00:00:00Z&to=2027-02-05T00:00:00.000001Z", "&from=2026-01-01T00:00:00.0000001Z&to=2026-01-02T00:00:00Z"]) expect((await get(range)).status).toBe(400);
  });
  it("answers 400 when the database refuses the range and 403 when it refuses the person", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "LOSSES_RANGE_INVALID" } }); expect((await get(good)).status).toBe(400);
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "LOSSES_DENIED" } }); expect((await get(good)).status).toBe(403);
    expect(mocks.note).not.toHaveBeenCalled();
  });
  it("passes a refused session on, and gives nothing when access changed during the read", async () => {
    mocks.resolve.mockResolvedValueOnce({ kind: "response", response: Response.json({}, { status: 403 }) });
    expect((await get(good)).status).toBe(403); expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.resolve.mockResolvedValueOnce(resolved).mockResolvedValueOnce({ ...resolved, actorUserId: id(91) });
    const response = await get(good); expect(response.status).toBe(403); expect(await response.json()).not.toHaveProperty("totals");
    mocks.resolve.mockResolvedValueOnce(resolved).mockResolvedValueOnce({ ...resolved, context: { ...resolved.context, venueId: id(98) } });
    const moved = await get(good); expect(moved.status).toBe(403); expect(await moved.json()).not.toHaveProperty("totals");
    mocks.resolve.mockResolvedValueOnce(resolved).mockResolvedValueOnce({ kind: "response", response: Response.json({ message: "no" }, { status: 403 }) });
    expect((await get(good)).status).toBe(403);
  });
  it("gives a shortened list with its full totals, and none of it when access ends during the read", async () => {
    const entry = { eventId: id(101), bottleId: id(6), kind: "waste", reason: null, note: null, occurredAt: "2026-10-14T12:00:00.000001Z", amountMl: 50, wholeBottle: false,
      identity: { wine_id: id(4), package_id: id(9), producer_name: "Producer", wine_name: "Syrah", vintage_kind: "year", vintage_year: 2020, volume_ml: 750, country_code: "FR" } };
    mocks.rpc.mockResolvedValue({ data: { version: 1, kind: "losses", tenantId: scope.tenantId, venueId: scope.venueId, from, to, entryCount: 3, totals: [{ kind: "waste", reason: null, entries: 3, wholeBottles: 0, amountMl: 150 }], entries: [entry] }, error: null });
    expect(await (await get(`${good}&limit=1`)).json()).toMatchObject({ entryCount: 3, truncated: true, entries: [{ eventId: id(101) }], totals: [{ entries: 3, amountMl: 150 }] });
    mocks.resolve.mockResolvedValueOnce(resolved).mockResolvedValueOnce({ kind: "response", response: Response.json({ message: "no" }, { status: 403 }) });
    const ended = await get(`${good}&limit=1`); expect(ended.status).toBe(403); expect(await ended.text()).not.toContain("Syrah");
  });
  it("answers 503 for any other failure, records it, and keeps its details private", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "private detail" } });
    const response = await get(good); expect(response.status).toBe(503); expect(await response.text()).not.toContain("private detail"); expect(mocks.note).toHaveBeenCalledOnce();
  });
});
