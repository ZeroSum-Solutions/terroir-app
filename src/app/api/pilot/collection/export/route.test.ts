import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ context: vi.fn(), read: vi.fn() }));
vi.mock("@/adapters/pilot/collection-api", () => ({ collectionContext: mocks.context }));
vi.mock("@/adapters/pilot/collection-read", () => ({ readCollection: mocks.read }));
import { GET } from "./route";
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const request = () => new Request(`http://localhost/api/pilot/collection/export?tenantId=${id(3)}`);
const context = { kind: "resolved", actorUserId: id(1), actorId: id(2), context: { tenantId: id(3), tenantName: "Private" }, client: {} };
const workspace = { actorUserId: id(1), scope: { actorId: id(2), tenantId: id(3) }, tenantName: "Private", bottles: [], locations: [], identities: [], photos: [] };
beforeEach(() => { vi.clearAllMocks(); mocks.context.mockResolvedValue(context); mocks.read.mockResolvedValue(workspace); });
describe("fresh private inventory export", () => {
  it.each([401, 403])("propagates current denial %i before reading anything", async status => {
    mocks.context.mockResolvedValue({ kind: "response", response: Response.json({ message: "denied" }, { status }) });
    expect((await GET(request())).status).toBe(status); expect(mocks.read).not.toHaveBeenCalled();
  });
  it("re-resolves current access and freshly reads for each explicit request without caching", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toMatchObject({ version: 1, rows: [], scope: workspace.scope });
    await GET(request()); expect(mocks.context).toHaveBeenCalledTimes(2); expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(mocks.read).toHaveBeenCalledWith(context.client, context, { inventoryOnly: true });
  });
  it.each([{ actorUserId: id(99) }, { scope: { ...workspace.scope, tenantId: id(99) } }, { scope: { ...workspace.scope, actorId: id(99) } }])("refuses a foreign or changed context", async patch => {
    mocks.read.mockResolvedValue({ ...workspace, ...patch });
    const response = await GET(request()); expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toContain(id(99));
  });
});
