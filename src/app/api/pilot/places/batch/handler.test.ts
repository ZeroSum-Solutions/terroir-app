import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as BatchMoveModule from "@/adapters/pilot/batch-move";
const mocks = vi.hoisted(() => ({ context: vi.fn(), commit: vi.fn() }));
vi.mock("@/adapters/pilot/physical-api", () => ({ physicalContext: mocks.context }));
vi.mock("@/adapters/pilot/batch-move", async (original) => ({ ...await original<typeof BatchMoveModule>(), commitBatch: mocks.commit }));
import { BatchCommandError, type BatchFailure } from "@/adapters/pilot/batch-move";
import { batchReceipt, moveRequest, setupRequest } from "@/domains/custody/batch-move.test-helper";
import { id, scope, user } from "@/domains/custody/venue-place.fixtures.test-helper";
import { POST } from "./route";

const context = { kind: "resolved", actorUserId: user, scope, client: {}, context: {} };
const post = (value: unknown = moveRequest) => POST(new Request("http://localhost/api/pilot/places/batch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(value) }));
beforeEach(() => { vi.resetAllMocks(); mocks.context.mockResolvedValue(context); mocks.commit.mockResolvedValue(batchReceipt(moveRequest)); });

describe("POST /api/pilot/places/batch", () => {
  it("answers with the request it recorded and its receipt", async () => {
    const response = await post();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ actorUserId: user, scope, canonicalRequest: JSON.stringify(moveRequest), receipt: batchReceipt(moveRequest) });
    expect(mocks.commit).toHaveBeenCalledExactlyOnceWith(context.client, moveRequest);
  });
  it("records a set-up through the same door", async () => {
    mocks.commit.mockResolvedValue(batchReceipt(setupRequest));
    expect(await (await post(setupRequest)).json()).toEqual({ actorUserId: user, scope, canonicalRequest: JSON.stringify(setupRequest), receipt: batchReceipt(setupRequest) });
    expect(mocks.commit).toHaveBeenCalledExactlyOnceWith(context.client, setupRequest);
  });
  it("answers malformed JSON and a body that never ends before any write, and keeps no copy", async () => {
    const send = (body: BodyInit) => POST(new Request("http://localhost/api/pilot/places/batch", { method: "POST", headers: { "content-type": "application/json" }, body, duplex: "half" } as RequestInit));
    const malformed = await send("{half"); expect(malformed.status).toBe(400); expect(malformed.headers.get("cache-control")).toContain("no-store");
    vi.useFakeTimers();
    try {
      const pending = send(new ReadableStream({ start() {} })); await vi.advanceTimersByTimeAsync(120_000);
      const slow = await pending; expect(slow.status).toBe(408); expect(slow.headers.get("cache-control")).toContain("no-store");
    } finally { vi.useRealTimers(); }
    expect(mocks.commit).not.toHaveBeenCalled();
  });
  it("says the result is unknown when anything else fails", async () => {
    mocks.commit.mockRejectedValue(new Error("connection lost"));
    const response = await post(); expect(response.status).toBe(503); expect(response.headers.get("cache-control")).toContain("no-store");
    expect(JSON.stringify(await response.json())).not.toContain("connection lost");
  });
  it("refuses a bad body, another account, another venue and an oversized body before any write", async () => {
    expect((await post({ ...moveRequest, extra: 1 })).status).toBe(400);
    expect((await post({ ...moveRequest, command: { ...moveRequest.command, quantity: 101 } })).status).toBe(400);
    expect((await post({ ...moveRequest, actorUserId: id(99) })).status).toBe(403);
    expect((await post({ ...moveRequest, scope: { ...scope, venueId: id(99) } })).status).toBe(403);
    expect((await post({ large: "x".repeat(128 * 1024) })).status).toBe(413);
    mocks.context.mockResolvedValue({ kind: "response", response: new Response(null, { status: 401 }) });
    expect((await post()).status).toBe(401);
    expect(mocks.commit).not.toHaveBeenCalled();
  });
  it.each<[BatchFailure, number]>([["batch_denied", 403], ["batch_review_required", 409], ["batch_rejected", 409], ["batch_uncertain", 503]])("answers %s with %i", async (code, status) => {
    mocks.commit.mockRejectedValue(new BatchCommandError(code));
    const response = await post();
    expect(response.status).toBe(status); expect(response.headers.get("cache-control")).toContain("no-store");
    if (status !== 503) expect(await response.json()).toEqual({ code });
  });
});
