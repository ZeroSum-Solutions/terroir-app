import { describe, expect, it, vi } from "vitest";

import {
  buildRedactedOutboundPayload,
  createLivePilotModel,
  DEFAULT_ALLOWED_DATA_CLASSES,
  executeProviderStep,
  PROPOSE_TOOL_NAME,
  ProviderTransportError,
  UnknownTurnRefError,
  type ProviderPolicyPort,
} from "./index";
import {
  ANTHROPIC_CFG,
  jsonResponse,
  makeFallback,
  makeModelInput,
  makePolicy,
  makeTestContext,
  OPENAI_CFG,
  TEST_IDS as IDS,
} from "./pilot-model.test-helper";

describe("createLivePilotModel", () => {
  it("captures Anthropic /v1/messages with redirect:error, max_tokens, redaction, and turn ref resolution", async () => {
    const captured: Array<{ url: string; init?: RequestInit; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const fetchImpl: typeof fetch = vi.fn(async (url, init) => {
      captured.push({ url: String(url), init, headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
      if (captured.length === 1) {
        return jsonResponse({ content: [{ type: "tool_use", id: "call-1", name: "stock_on_hand", input: { packageId: "ref_1" } }] });
      }
      return jsonResponse({
        content: [{
          type: "tool_use",
          id: "call-2",
          name: PROPOSE_TOOL_NAME,
          input: { intent: { kind: "count.commit", items: [{ kind: "sealed", lotId: "ref_2", custodyLocationId: "ref_3", countedPackages: 4 }] } },
        }],
      });
    });

    const fallback = makeFallback();
    const model = createLivePilotModel({ config: ANTHROPIC_CFG, policyPort: { check: async () => makePolicy() }, fallbackModel: fallback.model, fetchImpl });

    expect(await model.next(makeModelInput())).toEqual({ kind: "tool", callId: "call-1", name: "stock_on_hand", input: { packageId: IDS.packageId } });
    expect(captured[0].url).toBe("https://api.anthropic.com/v1/messages");
    expect(captured[0].init?.redirect).toBe("error");
    expect(captured[0].body.max_tokens).toBe(1024);
    expect(captured[0].headers["x-api-key"]).toBe("sk-ant-test-only");
    expect(JSON.stringify(captured[0].body)).not.toContain(IDS.packageId);
    expect(JSON.stringify(captured[0].body)).not.toContain(IDS.business);

    const step2 = await model.next(makeModelInput({
      messages: [
        { role: "user", text: "I counted 4 sealed bottles" },
        { role: "assistant", callId: "call-1", text: JSON.stringify({ tool: "stock_on_hand", input: { packageId: IDS.packageId } }) },
        { role: "tool", callId: "call-1", text: JSON.stringify({ data: { groups: [{ packageId: IDS.packageId, unitCost: 99, costCents: 9900, evidenceIds: [`stock_lot:${IDS.lotId}@${IDS.locationId}`] }] }, truncated: false }) },
      ],
    }));
    expect(step2).toEqual({
      kind: "propose",
      intent: { kind: "count.commit", items: [{ kind: "sealed", lotId: IDS.lotId, custodyLocationId: IDS.locationId, countedPackages: 4 }] },
    });
    expect(JSON.stringify(captured[1].body)).not.toContain("unitCost");
    expect(JSON.stringify(captured[1].body)).not.toContain("9900");
    expect(JSON.stringify(captured[1].body)).not.toContain(IDS.lotId);

    // Never restarts or calls provider/fallback again once a proposal has been created on this turn.
    expect((await model.next(makeModelInput())).kind).toBe("say");
    expect(captured).toHaveLength(2);
    expect(fallback.spy).not.toHaveBeenCalled();
  });

  it("captures OpenAI /v1/chat/completions with redirect:error, explicit max_tokens ceiling, and ref resolution", async () => {
    const captured: Array<{ url: string; init?: RequestInit; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const fetchImpl: typeof fetch = vi.fn(async (url, init) => {
      captured.push({ url: String(url), init, headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
      return jsonResponse({
        choices: [{
          message: {
            content: null,
            tool_calls: [{ id: "oai-1", type: "function", function: { name: "stock_on_hand", arguments: JSON.stringify({ packageId: "ref_1" }) } }],
          },
        }],
      });
    });

    const model = createLivePilotModel({
      config: OPENAI_CFG,
      policyPort: { check: async () => makePolicy({ provider: "openai", model: OPENAI_CFG.model }) },
      fallbackModel: makeFallback().model,
      fetchImpl,
    });

    expect(await model.next(makeModelInput())).toEqual({ kind: "tool", callId: "oai-1", name: "stock_on_hand", input: { packageId: IDS.packageId } });
    expect(captured[0].url).toBe("https://api.openai.com/v1/chat/completions");
    expect(captured[0].init?.redirect).toBe("error");
    expect(captured[0].body.max_tokens).toBe(1024);
    expect(captured[0].headers.authorization).toBe("Bearer sk-oai-test-only");
    expect(captured[0].body.parallel_tool_calls).toBe(false);
    expect(JSON.stringify(captured[0].body)).not.toContain(IDS.packageId);
  });

  it("rejects redirects via redirect:error and falls back cleanly without forwarding auth headers", async () => {
    const seenRedirects: Array<RequestRedirect | undefined> = [];
    const redirectFetch: typeof fetch = vi.fn(async (_url, init) => {
      seenRedirects.push(init?.redirect);
      if (init?.redirect === "error") throw new TypeError("Failed to fetch: redirect not allowed");
      return jsonResponse({ content: [{ type: "text", text: "should-not-follow-redirect" }] });
    });
    const fb = makeFallback("fallback-redirect-blocked");
    const model = createLivePilotModel({
      config: ANTHROPIC_CFG,
      policyPort: { check: async () => makePolicy() },
      fallbackModel: fb.model,
      fetchImpl: redirectFetch,
    });
    expect(await model.next(makeModelInput())).toEqual({ kind: "say", text: "fallback-redirect-blocked" });
    expect(seenRedirects).toEqual(["error"]);
  });

  it("keeps AbortController timeout active until response body read completes", async () => {
    const stalledBodyFetch: typeof fetch = vi.fn(async () => new Response(new ReadableStream({ start() { /* stalls after headers */ } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    const payload = buildRedactedOutboundPayload(makeModelInput(), { allowedDataClasses: DEFAULT_ALLOWED_DATA_CLASSES, maxOutboundChars: 12_000 });
    await expect(executeProviderStep({ config: ANTHROPIC_CFG, payload, deadlineMs: 25, fetchImpl: stalledBodyFetch }))
      .rejects.toMatchObject({ code: "timeout" } satisfies Partial<ProviderTransportError>);

    const fb = makeFallback("fallback-body-timeout");
    const model = createLivePilotModel({
      config: OPENAI_CFG,
      policyPort: { check: async () => makePolicy({ provider: "openai", model: OPENAI_CFG.model, deadlineMs: 25 }) },
      fallbackModel: fb.model,
      fetchImpl: stalledBodyFetch,
    });
    expect(await model.next(makeModelInput())).toEqual({ kind: "say", text: "fallback-body-timeout" });
  });

  it("makes zero outbound calls on preflight denial and catches revoked consent between tool steps", async () => {
    const fetchSpy = vi.fn<typeof fetch>(async () => jsonResponse({ content: [{ type: "tool_use", id: "c1", name: "stock_on_hand", input: {} }] }));
    const fallback = makeFallback("guided-after-revocation");
    let consented = false;
    const model = createLivePilotModel({ config: ANTHROPIC_CFG, policyPort: { check: async () => makePolicy({ allowed: consented }) }, fallbackModel: fallback.model, fetchImpl: fetchSpy });

    expect(await model.next(makeModelInput())).toEqual({ kind: "say", text: "guided-after-revocation" });
    expect(fetchSpy).not.toHaveBeenCalled();

    consented = true;
    expect((await model.next(makeModelInput())).kind).toBe("tool");
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    consented = false;
    expect(await model.next(makeModelInput())).toEqual({ kind: "say", text: "guided-after-revocation" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("falls back cleanly on header timeout, 429, and budget exhaustion", async () => {
    const hangingFetch: typeof fetch = vi.fn((_u, init) => new Promise<Response>((_res, rej) => {
      init?.signal?.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }));
    expect(await createLivePilotModel({ config: ANTHROPIC_CFG, policyPort: { check: async () => makePolicy({ deadlineMs: 15 }) }, fallbackModel: makeFallback("fallback-timeout").model, fetchImpl: hangingFetch }).next(makeModelInput()))
      .toEqual({ kind: "say", text: "fallback-timeout" });

    expect(await createLivePilotModel({ config: ANTHROPIC_CFG, policyPort: { check: async () => makePolicy() }, fallbackModel: makeFallback("fallback-429").model, fetchImpl: vi.fn(async () => jsonResponse({ error: "rate" }, 429)) }).next(makeModelInput()))
      .toEqual({ kind: "say", text: "fallback-429" });

    const neverFetch = vi.fn<typeof fetch>();
    expect(await createLivePilotModel({ config: ANTHROPIC_CFG, policyPort: { check: async () => makePolicy({ budgetRemainingCents: 0, reserveSpend: () => false }) }, fallbackModel: makeFallback("fallback-budget").model, fetchImpl: neverFetch }).next(makeModelInput()))
      .toEqual({ kind: "say", text: "fallback-budget" });
    expect(neverFetch).not.toHaveBeenCalled();
  });

  it("cleanly rejects malformed, multi-tool, unoffered-tool, and unknown-ref responses", async () => {
    const runWithResponse = (body: unknown) => createLivePilotModel({
      config: ANTHROPIC_CFG,
      policyPort: { check: async () => makePolicy() },
      fallbackModel: makeFallback().model,
      fetchImpl: vi.fn(async () => jsonResponse(body)),
    }).next(makeModelInput());

    await expect(runWithResponse({ content: [] })).rejects.toMatchObject({ code: "malformed_response" });
    await expect(runWithResponse({ content: [{ type: "tool_use", id: "c1", name: "stock_on_hand", input: {} }, { type: "tool_use", id: "c2", name: "stock_on_hand", input: {} }] }))
      .rejects.toMatchObject({ code: "multi_tool_response" } satisfies Partial<ProviderTransportError>);
    await expect(runWithResponse({ content: [{ type: "tool_use", id: "c1", name: "delete_everything", input: {} }] }))
      .rejects.toMatchObject({ code: "unoffered_tool" });
    await expect(runWithResponse({ content: [{ type: "tool_use", id: "c1", name: "stock_on_hand", input: { packageId: "ref_99" } }] }))
      .rejects.toBeInstanceOf(UnknownTurnRefError);
  });

  it("keeps two tenants on the same process strictly isolated", async () => {
    let budgetA = 5;
    const fetchSpy = vi.fn<typeof fetch>(async () => jsonResponse({ content: [{ type: "text", text: "Live answer for Tenant A" }] }));
    const policyPort: ProviderPolicyPort = {
      check: async (ctx) => ctx.place.businessId === IDS.business
        ? makePolicy({ budgetRemainingCents: budgetA, reserveSpend: (c) => { if (budgetA < c) return false; budgetA -= c; return true; } })
        : makePolicy({ allowed: false, budgetRemainingCents: 0, reserveSpend: () => false }),
    };

    const modelA = createLivePilotModel({ config: ANTHROPIC_CFG, policyPort, fallbackModel: makeFallback("fb-A").model, fetchImpl: fetchSpy });
    const modelB = createLivePilotModel({ config: ANTHROPIC_CFG, policyPort, fallbackModel: makeFallback("fb-B").model, fetchImpl: fetchSpy });

    expect(await modelA.next(makeModelInput({ context: makeTestContext({ place: { businessId: IDS.business, venueId: IDS.venue, timezone: "UTC" } }) }))).toEqual({ kind: "say", text: "Live answer for Tenant A" });
    expect(await modelB.next(makeModelInput({ context: makeTestContext({ place: { businessId: IDS.businessB, venueId: IDS.venue, timezone: "UTC" } }) }))).toEqual({ kind: "say", text: "fb-B" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(budgetA).toBe(4);
  });
});
