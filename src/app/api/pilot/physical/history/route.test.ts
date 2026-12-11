import { beforeEach, describe, expect, it, vi } from "vitest";
import { id, scope, bottle } from "@/domains/custody/fixtures.test-helper";
import { historyFixture } from "@/domains/custody/bottle-history.test-helper";
import { GET } from "./route";
const mocks = vi.hoisted(() => ({ context: vi.fn(), read: vi.fn() }));
vi.mock("@/adapters/pilot/physical-api", () => ({ physicalContext: mocks.context }));
vi.mock("@/adapters/pilot/bottle-history", () => ({ readBottleHistory: mocks.read }));
const client = {};
const context = { kind: "resolved", actorUserId: id(90), scope, client };
const request = (query = `bottleId=${bottle.bottleId}`) => new Request(`http://localhost/api/pilot/physical/history?${query}`);
beforeEach(() => { vi.clearAllMocks(); mocks.context.mockResolvedValue(context); mocks.read.mockResolvedValue(historyFixture()); });
describe("exact authenticated bottle history GET", () => {
  it("reads only the resolved actor/scope/bottle and rechecks authority before returning no-store data", async () => {
    const response = await GET(request()); expect(response.status).toBe(200); expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.read).toHaveBeenCalledWith(client, id(90), scope, bottle.bottleId);
    expect(mocks.context).toHaveBeenCalledTimes(2); expect(await response.json()).toEqual(historyFixture());
  });
  it("denies before a data read and rejects missing, malformed or repeated bottle IDs", async () => {
    mocks.context.mockResolvedValueOnce({ kind: "response", response: Response.json({ message: "denied" }, { status: 403 }) });
    expect((await GET(request())).status).toBe(403); expect(mocks.read).not.toHaveBeenCalled();
    for (const query of ["", "bottleId=invalid", `bottleId=${bottle.bottleId}&bottleId=${id(99)}`]) expect((await GET(request(query))).status).toBe(400);
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("hides a completed read after revocation or an identity change, and exposes no exception detail", async () => {
    mocks.context.mockResolvedValueOnce(context).mockResolvedValueOnce({ kind: "response", response: Response.json({ message: "denied" }, { status: 403 }) });
    expect((await GET(request())).status).toBe(403);
    mocks.context.mockResolvedValueOnce(context).mockResolvedValueOnce({ ...context, actorUserId: id(99) });
    expect((await GET(request())).status).toBe(403);
    mocks.read.mockRejectedValueOnce(new Error("private_cost_secret"));
    const response = await GET(request()); expect(response.status).toBe(503); expect(await response.text()).not.toContain("private_cost_secret");
  });
});
