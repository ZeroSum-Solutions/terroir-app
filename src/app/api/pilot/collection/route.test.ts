import { beforeEach, describe, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({ createClient: vi.fn(), scope: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/pilot/collection-scope", () => ({ resolvePersonalScope: mocks.scope }));
vi.mock("@/adapters/pilot/collection-read", () => ({ readCollection: mocks.read }));
import { GET, POST } from "./route";
import { canonicalCollectionRequest, collectionRequestSchema } from "@/domains/pilot/collection/contract";
const id = (n: number) => `00000000-0000-0000-0000-${n.toString().padStart(12, "0")}`;
const operation = () => collectionRequestSchema.parse({ version: 1, actorUserId: id(1), scope: { actorId: id(2), tenantId: id(3) }, operationKey: id(4), command: { version: 1, kind: "location", name: "Cellar", parentLocationId: null, locationKind: "personal_cellar" } });
const rpc = vi.fn();
beforeEach(() => { vi.clearAllMocks(); mocks.createClient.mockResolvedValue({ rpc }); mocks.scope.mockResolvedValue({ kind: "resolved", actorUserId: id(1), actorId: id(2), context: { tenantId: id(3), tenantName: "Private" } }); });
const request = (body: unknown) => new Request(`http://localhost/api/pilot/collection?tenantId=${id(3)}`, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
describe("collection HTTP ownership and recovery boundary", () => {
    it("freshly authorizes recovery access without loading any inventory or photo history", async () => {
        mocks.read.mockRejectedValue(new Error("photo_history_too_large"));
        const req = new Request(`http://localhost/api/pilot/collection?tenantId=${id(3)}&view=recovery-access`);
        const response = await GET(req);
        expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toContain("no-store");
        expect(await response.json()).toEqual({ actorUserId: id(1), scope: { tenantId: id(3), actorId: id(2) } });
        await GET(req); expect(mocks.scope).toHaveBeenCalledTimes(2); expect(mocks.read).not.toHaveBeenCalled(); expect(rpc).not.toHaveBeenCalled();
    });
    it.each([401, 403])("propagates current recovery-access denial %i without reading data", async status => {
        mocks.scope.mockResolvedValue({ kind: "response", response: Response.json({ message: "denied" }, { status }) });
        const response = await GET(new Request(`http://localhost/api/pilot/collection?tenantId=${id(3)}&view=recovery-access`));
        expect(response.status).toBe(status); expect(mocks.read).not.toHaveBeenCalled(); expect(rpc).not.toHaveBeenCalled();
    });
    it("rejects unknown/repeated view selectors and malformed recovery identities", async () => {
        for (const suffix of ["view=unknown", "view=recovery-access&view=recovery-access"]) {
            expect((await GET(new Request(`http://localhost/api/pilot/collection?tenantId=${id(3)}&${suffix}`))).status).toBe(400);
        }
        mocks.scope.mockResolvedValue({ kind: "resolved", actorUserId: "not-an-id", actorId: id(2), context: { tenantId: id(3), tenantName: "Private" } });
        expect((await GET(new Request(`http://localhost/api/pilot/collection?tenantId=${id(3)}&view=recovery-access`))).status).toBe(503);
        expect(mocks.read).not.toHaveBeenCalled();
    });

    it("refuses a control character in the source reference as a final rejection, before any write", async () => {
        const r = operation(); const add = { ...r, command: { version: 1, kind: "add", packageId: id(8), packageCount: 1, locationId: id(6), sourceRef: "Invoice\t42", consent: true, consentVersion: "collection-v1" } };
        const response = await POST(request(add)); expect(response.status).toBe(409); expect(await response.json()).toMatchObject({ code: "operation_rejected" }); expect(rpc).not.toHaveBeenCalled();
    });
    it("still passes a control character in an identity source reference to the ledger, which accepts it", async () => {
        const r = operation(); rpc.mockResolvedValue({ data: null, error: { code: "40001", message: "retry" } });
        const identity = { ...r, command: { version: 1, kind: "identity", producerName: "Grower", wineName: "Cuvee", vintageKind: "unknown", vintageYear: null, volumeMl: 750, rights: "owner-created", sourceRef: "Invoice\t42", consent: true, consentVersion: "collection-v1" } };
        const response = await POST(request(identity)); expect(response.status).toBe(503); expect(rpc).toHaveBeenCalledTimes(1);
    });
    it("returns a prompt conflict for named stale-state PT409 without claiming confirmation", async () => { rpc.mockResolvedValue({ data: null, error: { code: "PT409", message: "PHYSICAL_STALE_STATE" } }); const response=await POST(request(operation())); expect(response.status).toBe(409); expect(await response.json()).toMatchObject({ code:"operation_rejected" }); });
    it("retains uncertainty for genuine serialization failures instead of declaring rejection", async()=>{rpc.mockResolvedValue({data:null,error:{code:"40001",message:"could not serialize"}});const response=await POST(request(operation()));expect(response.status).toBe(503);expect(await response.json()).toMatchObject({code:"confirmation_unavailable"});});
    it("propagates owner denial before any read or RPC", async () => { mocks.scope.mockResolvedValue({ kind: "response", response: Response.json({ message: "denied" }, { status: 403 }) }); expect((await GET(request(null))).status).toBe(403); expect((await POST(request(operation()))).status).toBe(403); expect(rpc).not.toHaveBeenCalled(); expect(mocks.read).not.toHaveBeenCalled(); });
    it("refuses a changed actor or tenant before sending a writer", async () => { const r = operation(); expect((await POST(request({ ...r, actorUserId: id(99) }))).status).toBe(403); expect((await POST(request({ ...r, scope: { ...r.scope, tenantId: id(99) } }))).status).toBe(403); expect(rpc).not.toHaveBeenCalled(); });
    it("returns a matched persistent receipt without caching and retries the exact command", async () => { const r = operation(); rpc.mockResolvedValue({ data: { version: 1, kind: "collection", action: "location", operationKey: r.operationKey, tenantId: r.scope.tenantId, venueId: null, actorId: r.scope.actorId, eventId: id(8), replayed: true, locationId: id(9) }, error: null }); const first = await POST(request(r)); const second = await POST(request(r)); expect(first.status).toBe(200); expect(first.headers.get("cache-control")).toContain("no-store"); expect((await second.json()).canonicalRequest).toBe(canonicalCollectionRequest(r)); expect(rpc.mock.calls[0]).toEqual(rpc.mock.calls[1]); expect(rpc.mock.calls[0][1].p_venue_id).toBeNull(); });
    it("cannot confirm a mismatched receipt or trust oversized bodies with no Content-Length", async () => { rpc.mockResolvedValue({ data: {}, error: null }); expect((await POST(request(operation()))).status).toBe(503); expect((await POST(request({ payload: "x".repeat(30000) }))).status).toBe(413); });
    it("returns 400 for malformed JSON syntax and 408 for stalled body timeouts", async () => {
        const badJson = new Request(`http://localhost/api/pilot/collection?tenantId=${id(3)}`, { method: "POST", body: "{not-json", headers: { "Content-Type": "application/json" } });
        expect((await POST(badJson)).status).toBe(400);
        vi.useFakeTimers();
        try {
            const stalled = new Request(`http://localhost/api/pilot/collection?tenantId=${id(3)}`, {
                method: "POST",
                body: new ReadableStream<Uint8Array>({}),
                headers: { "Content-Type": "application/json" },
                duplex: "half",
            } as RequestInit);
            const outcome = POST(stalled);
            await vi.advanceTimersByTimeAsync(30000);
            expect((await outcome).status).toBe(408);
        } finally {
            vi.useRealTimers();
        }
        expect(rpc).not.toHaveBeenCalled();
    });
});
