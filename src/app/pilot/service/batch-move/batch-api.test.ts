import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as BatchMoveModule from "@/adapters/pilot/batch-move";
const mocks = vi.hoisted(() => ({ context: vi.fn(), commit: vi.fn() }));
vi.mock("@/adapters/pilot/physical-api", () => ({ physicalContext: mocks.context }));
vi.mock("@/adapters/pilot/batch-move", async (original) => ({ ...await original<typeof BatchMoveModule>(), commitBatch: mocks.commit }));
import { BatchCommandError } from "@/adapters/pilot/batch-move";
import { POST } from "@/app/api/pilot/places/batch/route";
import { batchReceipt, moveRequest, setupRequest } from "@/domains/custody/batch-move.test-helper";
import { scope, user } from "@/domains/custody/venue-place.fixtures.test-helper";
import { submitBatch } from "./batch-api";

const answers = (reply: (url: string, init: RequestInit) => Response | Promise<Response>) => { const fetch = vi.fn(async (url: string, init: RequestInit) => reply(url, init)); vi.stubGlobal("fetch", fetch); return fetch; };
beforeEach(() => { vi.resetAllMocks(); mocks.context.mockResolvedValue({ kind: "resolved", actorUserId: user, scope, client: {}, context: {} }); });
afterEach(() => vi.unstubAllGlobals());

describe("sending a batch", () => {
  it.each([moveRequest, setupRequest])("posts the exact request to its own venue and accepts what the route answers", async (request) => {
    mocks.commit.mockResolvedValue(batchReceipt(request));
    const fetch = answers((url, init) => POST(new Request(`http://localhost${url}`, init)));
    expect(await submitBatch(request)).toEqual({ status: "confirmed", receipt: batchReceipt(request) });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(`/api/pilot/places/batch?businessId=${scope.tenantId}&venueId=${scope.venueId}`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request), cache: "no-store", signal: expect.any(AbortSignal) });
    expect(mocks.commit).toHaveBeenCalledExactlyOnceWith({}, request);
  });
  it.each([["batch_denied", { status: "refused", why: "denied" }], ["batch_review_required", { status: "review" }], ["batch_rejected", { status: "rejected" }], ["batch_uncertain", { status: "uncertain" }]] as const)("reads the route’s %s", async (code, expected) => {
    mocks.commit.mockRejectedValue(new BatchCommandError(code)); answers((url, init) => POST(new Request(`http://localhost${url}`, init)));
    expect(await submitBatch(moveRequest)).toEqual(expected);
  });
  it("tells a lost sign-in and another account apart from removed access", async () => {
    answers(() => new Response(null, { status: 401 })); expect(await submitBatch(moveRequest)).toEqual({ status: "refused", why: "signed-out" });
    answers(() => Response.json({ message: "Return to the original account and venue." }, { status: 403 })); expect(await submitBatch(moveRequest)).toEqual({ status: "refused", why: "other" });
    answers(() => new Response(null, { status: 413 })); expect(await submitBatch(moveRequest)).toEqual({ status: "refused", why: "other" });
  });
  it("counts no answer in time as unknown, also when only the body never ends, and stops waiting", async () => {
    const silent = answers(() => new Promise<Response>(() => {}));
    expect(await submitBatch(moveRequest, 5)).toEqual({ status: "uncertain" }); expect((silent.mock.calls[0][1].signal as AbortSignal).aborted).toBe(true);
    answers(() => new Response(new ReadableStream({ start() {} }), { status: 200 }));
    expect(await submitBatch(moveRequest, 5)).toEqual({ status: "uncertain" });
  });
});
