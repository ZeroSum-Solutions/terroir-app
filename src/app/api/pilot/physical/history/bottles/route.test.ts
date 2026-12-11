import { beforeEach, describe, expect, it, vi } from "vitest";
import { id, scope } from "@/domains/custody/fixtures.test-helper";
import { GET } from "./route";
const mocks = vi.hoisted(() => ({ context: vi.fn(), read: vi.fn() }));
vi.mock("@/adapters/pilot/physical-api", () => ({ physicalContext: mocks.context }));
vi.mock("@/adapters/pilot/bottle-history-catalog", () => ({ readHistoricalBottles: mocks.read }));
const client = {}, context = { kind: "resolved", actorUserId: id(90), scope, client };
const request = (query = "") => new Request(`http://localhost/api/pilot/physical/history/bottles?${query}`);
const page = { version: 1, actorUserId: id(90), scope, after: null, bottles: [], nextAfter: null,
  observation: { startedAt: "2026-10-16T23:00:00Z", completedAt: "2026-10-16T23:00:01Z", consistency: "multiquery" } };
beforeEach(() => { vi.clearAllMocks(); mocks.context.mockResolvedValue(context); mocks.read.mockResolvedValue(page); });
describe("historical bottle catalog GET", () => {
  it("uses only authenticated actor/scope and explicit cursor, rechecking authority with no-store data", async () => {
    const response = await GET(request()); expect(response.status).toBe(200); expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual(page); expect(mocks.read).toHaveBeenCalledWith(client, id(90), scope, null);
    expect(mocks.context).toHaveBeenCalledTimes(2);
    await GET(request(`after=${id(100).toUpperCase()}`)); expect(mocks.read).toHaveBeenLastCalledWith(client, id(90), scope, id(100));
  });
  it("denies anonymous/foreign authority before reading and refuses malformed or repeated cursor", async () => {
    for (const status of [401, 403]) {
      mocks.context.mockResolvedValueOnce({ kind: "response", response: Response.json({ message: "denied" }, { status }) });
      expect((await GET(request())).status).toBe(status);
    }
    for (const query of ["after=", "after=bad", `after=${id(100)}&after=${id(101)}`]) expect((await GET(request(query))).status).toBe(400);
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("hides the page after revocation and any actor/scope change", async () => {
    mocks.context.mockResolvedValueOnce(context).mockResolvedValueOnce({ kind: "response", response: Response.json({ message: "denied" }, { status: 403 }) });
    expect((await GET(request())).status).toBe(403);
    for (const fresh of [{ ...context, actorUserId: id(99) }, ...["actorId", "tenantId", "venueId"].map(key => ({ ...context, scope: { ...scope, [key]: id(99) } }))]) {
      mocks.context.mockResolvedValueOnce(context).mockResolvedValueOnce(fresh);
      const response = await GET(request()); expect(response.status).toBe(403); expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(await response.text()).not.toContain("bottles");
    }
  });
  it("keeps failures safe rather than returning an empty successful catalog", async () => {
    mocks.read.mockRejectedValueOnce(new Error("private_cost_secret"));
    const response = await GET(request()); expect(response.status).toBe(503); expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.text()).not.toContain("private_cost_secret");
  });
});
