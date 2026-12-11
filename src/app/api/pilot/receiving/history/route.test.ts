import { beforeEach, describe, expect, it, vi } from "vitest";
import { id } from "@/domains/custody/fixtures.test-helper";
import { GET as history } from "./route";
import { GET as exportHistory } from "../export/route";
const mocks = vi.hoisted(() => ({ create: vi.fn(), resolve: vi.fn(), read: vi.fn(), decide: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.create }));
vi.mock("@/adapters/pilot/receiving-history", () => ({ readReceiptHistory: mocks.read }));
vi.mock("@/adapters/pilot/receiving-catalog", () => ({ createAuthorityAdapter: () => ({ decide: mocks.decide }) }));
vi.mock("@/lib/pilot/scope-context", () => ({ NO_STORE: { "Cache-Control": "no-store" }, pilotJson: (message: string, status: number) => Response.json({ message }, { status }), resolvePilotScope: mocks.resolve }));
const context = { businessId: id(1), venueId: id(2), venueName: "Venue", role: "owner" };
const row = { receiptId: id(20), businessId: id(1), venueId: id(2), packageId: id(30), sourceRef: "=unsafe spreadsheet text", receivedAt: "2026-10-11T00:00:00Z", correctsReceiptId: null, packageCount: 6, packageVolumeMl: 750, producerName: "Producer", wineName: "Wine", vintageKind: "year", vintageYear: 2021, reversed: false, reversedAt: null, correctionEventId: null };
beforeEach(() => { vi.clearAllMocks(); mocks.resolve.mockResolvedValue({ kind: "resolved", actorUserId: id(90), actorId: id(91), context }); mocks.read.mockResolvedValue([row]); mocks.decide.mockResolvedValue({ allowed: false }); });
describe("authorized receipt history/export routes", () => {
  it("reads only resolved scope and derives correction presentation from grants rather than owner role", async () => {
    const response = await history(new Request("http://localhost/api/pilot/receiving/history")); const data = await response.json();
    expect(response.status).toBe(200); expect(mocks.read).toHaveBeenCalledWith(await mocks.create.mock.results[0].value, { businessId: id(1), venueId: id(2) });
    expect(data.permissions).toEqual({ canReceive: false, canCorrect: false, canReplace: false });
    expect(mocks.decide).toHaveBeenCalledWith({ actorId: id(91), businessId: id(1), venueId: id(2), required: ["can_receive", "can_correct"] });
  });
  it("denies before data read and exports formula-protected cost-free history with no-store headers", async () => {
    mocks.resolve.mockResolvedValueOnce({ kind: "response", response: Response.json({ message: "denied" }, { status: 403 }) });
    expect((await exportHistory(new Request("http://localhost/api/pilot/receiving/export"))).status).toBe(403); expect(mocks.read).not.toHaveBeenCalled();
    const response = await exportHistory(new Request("http://localhost/api/pilot/receiving/export"));
    expect(response.headers.get("Content-Type")).toContain("text/csv"); expect(response.headers.get("Cache-Control")).toBe("no-store");
    const csv = await response.text(); expect(csv).toContain("'=unsafe spreadsheet text"); expect(csv).not.toContain("cost");
  });
});
