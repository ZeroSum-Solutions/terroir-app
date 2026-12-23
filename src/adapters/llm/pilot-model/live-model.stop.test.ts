import { describe, expect, it, vi } from "vitest";

import { buildRedactedOutboundPayload, createLivePilotModel, DEFAULT_ALLOWED_DATA_CLASSES, executeProviderStep } from "./index";
import { ANTHROPIC_CFG, jsonResponse, makeFallback, makeModelInput, makePolicy } from "./pilot-model.test-helper";
import type { TenantProviderPolicy } from "./policy";

const SAY = { content: [{ type: "text", text: "Six." }] };

function live(check: () => Promise<TenantProviderPolicy>, fetchImpl: typeof fetch) {
  const fallback = makeFallback();
  return { fallback, model: createLivePilotModel({ config: ANTHROPIC_CFG, policyPort: { check }, fallbackModel: fallback.model, fetchImpl }) };
}

describe("createLivePilotModel: Stop", () => {
  it("reserves no spend and calls nothing when it was stopped during the policy check", async () => {
    const controller = new AbortController();
    const reserveSpend = vi.fn(() => true);
    const fetchImpl = vi.fn(async () => jsonResponse(SAY));
    const { model, fallback } = live(async () => { controller.abort(); return makePolicy({ reserveSpend }); }, fetchImpl);
    await expect(model.next(makeModelInput(), controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(reserveSpend).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(fallback.spy).not.toHaveBeenCalled();
  });

  it("does not turn to the guided model when the policy check fails after a stop", async () => {
    const controller = new AbortController();
    const { model, fallback } = live(async () => { controller.abort(); throw new Error("down"); }, vi.fn());
    await expect(model.next(makeModelInput(), controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(fallback.spy).not.toHaveBeenCalled();
  });

  it("sends no request when it was stopped while spend was being reserved", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(async () => jsonResponse(SAY));
    const { model } = live(async () => makePolicy({ reserveSpend: () => { controller.abort(); return true; } }), fetchImpl);
    await expect(model.next(makeModelInput(), controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("cancels the request in flight, and does not treat it as a timeout", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>((_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason));
    }));
    const { model, fallback } = live(async () => makePolicy(), fetchImpl);
    const step = model.next(makeModelInput(), controller.signal);
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalled());
    controller.abort();
    await expect(step).rejects.toMatchObject({ name: "AbortError" });
    expect(fallback.spy).not.toHaveBeenCalled();
  });

  it("rejects with the Stop, not a timeout, while the reply is still being read", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(new ReadableStream({ start() { /* never ends */ } }), { status: 200 }));
    const payload = buildRedactedOutboundPayload(makeModelInput(), { allowedDataClasses: DEFAULT_ALLOWED_DATA_CLASSES, maxOutboundChars: 12_000 });
    const step = executeProviderStep({ config: ANTHROPIC_CFG, payload, deadlineMs: 5_000, fetchImpl, signal: controller.signal });
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalled());
    controller.abort();
    await expect(step).rejects.toMatchObject({ name: "AbortError" });
  });
});
