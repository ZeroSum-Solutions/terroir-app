import { beforeEach, describe, expect, it, vi } from "vitest";

import { id, scope } from "@/domains/custody/fixtures.test-helper";
import { operationLookupSchema } from "@/domains/custody/operation-lookup";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({ resolve: vi.fn(), rpc: vi.fn(), note: vi.fn(), client: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.client }));
vi.mock("@/lib/observability/note-failure", () => ({ noteFailure: mocks.note }));
vi.mock("@/lib/pilot/scope-context", async (original) => ({ ...await original<typeof import("@/lib/pilot/scope-context")>(), resolvePilotScope: mocks.resolve }));

const resolved = { kind: "resolved", actorUserId: id(90), actorId: scope.actorId,
  context: { businessId: scope.tenantId, venueId: scope.venueId, businessName: "A", venueName: "A" } };
const recorded = { version: 1, status: "recorded", kind: "physical_service", recordedAt: "2026-12-20T18:00:00.000001Z", payloadSha256: "ab".repeat(32) };
const nothing = { version: 1, status: "not_recorded_yet" };
const refused = { kind: "response", response: Response.json({ message: "no" }, { status: 403 }) };
const get = (query: string) => GET(new Request(`http://localhost/api/pilot/stock/operation?businessId=${scope.tenantId}&venueId=${scope.venueId}${query}`));
const key = `&operationKey=${id(10)}`;

/** Nothing but a 200 may carry a status: a failure must not read like either answer. */
async function isNoAnswer(response: Response, status: number) {
  expect(response.status).toBe(status);
  const text = await response.text();
  expect(text).not.toContain("recorded"); expect(text).not.toContain("private detail");
}
beforeEach(() => {
  vi.clearAllMocks(); mocks.resolve.mockReset(); mocks.rpc.mockReset(); mocks.resolve.mockResolvedValue(resolved);
  mocks.rpc.mockResolvedValue({ data: recorded, error: null });
  mocks.client.mockImplementation(async () => ({ rpc: mocks.rpc }));
});

describe("GET /api/pilot/stock/operation", () => {
  it.each([recorded, nothing])("answers for the caller's own key, uncached: $status", async (answer) => {
    mocks.rpc.mockResolvedValue({ data: answer, error: null });
    const response = await get(key);
    expect(response.status).toBe(200); expect(response.headers.get("Cache-Control")).toBe("no-store"); expect(response.headers.get("Vary")).toBe("Cookie");
    const body = await response.json();
    expect(body).toEqual({ version: 1, actorUserId: id(90), scope, operationKey: id(10), answer });
    expect(operationLookupSchema.parse(body)).toEqual(body);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("pilot_read_operation", { p_business_id: scope.tenantId, p_venue_id: scope.venueId, p_operation_key: id(10) });
  });
  it("asks about one key however it is written", async () => {
    expect(id(10).toUpperCase()).not.toBe(id(10));
    const body = await (await get(`&operationKey=${id(10).toUpperCase()}`)).json();
    expect(body.operationKey).toBe(id(10)); expect(mocks.rpc.mock.lastCall?.[1].p_operation_key).toBe(id(10));
  });
  it("checks access before and after the read with one client", async () => {
    await get(key);
    expect(mocks.client).toHaveBeenCalledOnce(); expect(mocks.resolve).toHaveBeenCalledTimes(2);
    expect(mocks.resolve.mock.calls[1][1]).toBe(await mocks.client.mock.results[0].value);
  });
  it.each([["no key", ""], ["an empty key", "&operationKey="], ["a word", "&operationKey=latest"], ["two keys", `${key}&operationKey=${id(11)}`]])("answers 400 for %s without reading", async (_name, query) => {
    await isNoAnswer(await get(query), 400); expect(mocks.rpc).not.toHaveBeenCalled(); expect(mocks.note).not.toHaveBeenCalled();
  });
  it("passes a refused session on without reading", async () => {
    mocks.resolve.mockResolvedValueOnce({ ...refused, response: refused.response.clone() });
    await isNoAnswer(await get(key), 403); expect(mocks.rpc).not.toHaveBeenCalled();
  });
  describe.each([recorded, nothing])("when the read says $status", (answer) => {
    it.each<[string, () => unknown]>([["access ended", () => ({ ...refused, response: refused.response.clone() })],
      ["another person signed in", () => ({ ...resolved, actorUserId: id(91) })], ["the person's record changed", () => ({ ...resolved, actorId: id(97) })],
      ["the business changed", () => ({ ...resolved, context: { ...resolved.context, businessId: id(96) } })],
      ["the venue changed", () => ({ ...resolved, context: { ...resolved.context, venueId: id(98) } })]])("gives no answer when %s meanwhile", async (_name, later) => {
      mocks.rpc.mockResolvedValue({ data: answer, error: null });
      mocks.resolve.mockResolvedValueOnce(resolved).mockResolvedValueOnce(later());
      await isNoAnswer(await get(key), 403);
    });
  });
  it.each<[string, unknown]>([["the read fails", { data: null, error: { message: "private detail" } }], ["the reply is empty", { data: null, error: null }],
    ["the reply makes no sense", { data: { version: 1, status: "missing" }, error: null }]])("answers 503 and records it when %s", async (_name, reply) => {
    mocks.rpc.mockResolvedValue(reply);
    await isNoAnswer(await get(key), 503); expect(mocks.note).toHaveBeenCalledOnce();
  });
});
