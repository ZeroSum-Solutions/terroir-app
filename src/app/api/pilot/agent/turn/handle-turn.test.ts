import { beforeEach, describe, expect, it, vi } from "vitest";

import { ConversationStoreFault } from "@/adapters/agents/conversation-store";
import { createProposalOnlyWriter } from "@/adapters/agents/proposal-only-client";
import { DEFAULT_ALLOWED_DATA_CLASSES, type ServerProviderConfig } from "@/adapters/llm/pilot-model";
import { TURN_UNSURE_TEXT, deriveConversationId, type ModelStep, type TurnContext } from "@/domains/agents/conversation";
import { ACCEPTED_NOTICE, SIMPLER_NOTICE } from "@/domains/agents/conversation/read-labels";
import { APPROVAL, PACKAGE, fakeTools } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { proposalView } from "@/domains/agents/proposal-view.test-helper";
import { __resetRateLimitForTests } from "@/lib/api/rate-limit";
import { FAKE_BUSINESS_B, FAKE_VENUE_B1, fakeScopeClient, fakeVenueGrant } from "@/test/fixtures/pilot-scope-client";
import { resetConversationStore, type MemoryConversationStore } from "./conversation-store.test-helper";
import { FIRST_TURN, ISSUED, OWNER, START_KEY, placedContext, readSampleNames } from "./turn-route.test-helper";

const createClientMock = vi.hoisted(() => vi.fn());
const transportClientMock = vi.hoisted(() => vi.fn());
const resolveAssistantMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock, createClientWithTransport: transportClientMock }));
vi.mock("@/lib/supabase/config", () => ({ requireSupabasePublicConfig: () => ({ url: "http://127.0.0.1:58321", publishableKey: "test" }) }));
vi.mock("./assistant", () => ({ resolveTurnAssistant: resolveAssistantMock }));
vi.mock("@/adapters/agents/conversation-store", async (importOriginal) =>
  (await import("./conversation-store.test-helper")).mockedStoreModule(importOriginal as never));

import { handleTurn, type TurnHandlerOptions } from "./handle-turn";
import { createTurnLimiter } from "./turn-limits";
import { memoryTraceSink } from "./turn-trace-sink";

const LOOKUP = { kind: "tool", callId: "c1", name: "catalog.find", input: {} } as ModelStep;
const PROPOSE = { kind: "propose", intent: { kind: "receive.commit", approvalId: APPROVAL, packageId: PACKAGE, packageCount: "6", sourceRef: "DEL-6" } } as ModelStep;
const SIX: ModelStep = { kind: "say", text: "Six." };
const TIMED_OUT = "That took too long, so it was stopped. Nothing was prepared or changed. Ask again, or ask about one wine or place.";
const never = () => new Promise<never>(() => {});

let store: MemoryConversationStore;
let trace: ReturnType<typeof memoryTraceSink>;
let options: TurnHandlerOptions;
const rpc = vi.fn();
const view = vi.fn();

const ask = (body: unknown = FIRST_TURN, more: TurnHandlerOptions & { signal?: AbortSignal } = {}) => handleTurn(
  new Request("http://127.0.0.1:3140/api/pilot/agent/turn", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: more.signal }),
  createProposalOnlyWriter, { ...options, ...more });
const turnNumber = (turn: number, message = "Which bottles are open?") => ({ conversationId: ISSUED, turn, message, screen: { route: "/pilot/today" } });
const stored = (turn = 1) => store.held.get(ISSUED)?.turns.get(turn);

function assistant(next: (index: number) => unknown, contextFor: (turn: number) => TurnContext | Promise<TurnContext> = placedContext) {
  let index = 0;
  const model = vi.fn(async () => next(index++));
  resolveAssistantMock.mockReturnValue({ model: { next: model }, tools: fakeTools(),
    buildContext: async ({ conversation }: { conversation: { turn: number } }) => contextFor(conversation.turn) });
  return model;
}
const plays = (...steps: ModelStep[]) => assistant((index) => steps[index]);

const CONFIG: ServerProviderConfig = { provider: "anthropic", model: "claude-test-1", baseUrl: "https://api.anthropic.com", apiKey: "sk-ant-route-test" };
const policyPort = { check: async () => ({ allowed: true, provider: "anthropic" as const, model: CONFIG.model, consentRevision: "c-1",
  allowedDataClasses: DEFAULT_ALLOWED_DATA_CLASSES, maxOutboundChars: 12_000, deadlineMs: 5_000, budgetRemainingCents: 50, reserveSpend: () => true }) };

/** The real live model over a fake provider. */
async function live(fetchImpl: typeof fetch) {
  const actual = await vi.importActual<typeof import("./assistant")>("./assistant");
  resolveAssistantMock.mockImplementation((client) => ({
    ...actual.resolveTurnAssistant(client, { tools: fakeTools(), providerConfig: CONFIG, policyPort, fetchImpl, readNames: readSampleNames })!, buildContext: async () => placedContext() }));
}

beforeEach(() => {
  vi.clearAllMocks();
  store = resetConversationStore();
  trace = memoryTraceSink();
  options = { trace, limiter: createTurnLimiter() };
  view.mockReturnValue({ data: null, error: { code: "42501", message: "STOCK_PERMISSION_DENIED" } });
  createClientMock.mockImplementation(async () => ({ ...fakeScopeClient(), rpc: async (_name: string, args: unknown) => view(args) }));
  rpc.mockImplementation(async (_name, args) => ({ data: proposalView({ id: args.p_id, businessId: args.p_business_id, venueId: args.p_venue_id,
    operationKey: args.p_payload.operationKey }), error: null }));
  transportClientMock.mockResolvedValue({ rpc });
});

describe("limits", () => {
  it("answers 429 at venue A's limit and leaves no turn, while venue B still gets its answer", async () => {
    options = { trace, limiter: createTurnLimiter({ venue: 1 }) };
    const model = assistant(() => SIX);
    expect((await ask()).status).toBe(200);
    const refused = await ask(turnNumber(2));
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(await refused.json()).toEqual({ code: "limited", message: expect.stringMatching(/^This venue has asked a lot in the last minute\. Your question wasn’t sent\. Wait \d+ seconds?, then ask again\.$/) });
    expect(store.begin).toHaveBeenCalledTimes(1);
    expect(store.held.get(ISSUED)!.lastTurn).toBe(1);
    expect(model).toHaveBeenCalledTimes(1);
    expect(trace.records).toHaveLength(1);

    const place = { businessId: FAKE_BUSINESS_B, venueId: FAKE_VENUE_B1 };
    const id = await deriveConversationId({ ...OWNER, ...place }, START_KEY);
    createClientMock.mockResolvedValue(fakeScopeClient({
      grants: { data: [fakeVenueGrant({ tenant_id: FAKE_BUSINESS_B, venue_id: FAKE_VENUE_B1 })], error: null },
      businesses: { data: [{ id: FAKE_BUSINESS_B, name: "Business B" }], error: null },
      venues: { data: [{ id: FAKE_VENUE_B1, business_id: FAKE_BUSINESS_B, name: "Venue B1" }], error: null },
    }));
    assistant(() => SIX, () => ({ ...placedContext(), place: { ...place, timezone: "UTC" }, conversation: { id, turn: 1 } }));
    const other = await ask();
    expect(other.status).toBe(200);
    expect(await other.json()).toMatchObject({ conversation: { id }, result: { kind: "answer", text: "Six." } });
  });

  it("gives a failed turn its outcome at the limit and doesn't run it again", async () => {
    options = { trace, limiter: createTurnLimiter({ person: 1 }) };
    const model = assistant(() => { throw new Error("down"); });
    await ask();
    expect(stored()).toMatchObject({ status: "failed" });
    expect(await (await ask()).json()).toMatchObject({ replay: true, turn: { status: "failed" } });
    expect(model).toHaveBeenCalledTimes(1);
  });

  it("still gives a finished turn its outcome at the limit, and not a changed one", async () => {
    options = { trace, limiter: createTurnLimiter({ person: 1 }) };
    const model = plays(SIX);
    await ask();
    expect(await (await ask()).json()).toMatchObject({ replay: true, turn: { turn: 1, status: "answered" } });
    const changed = await ask({ ...FIRST_TURN, message: "Something else." });
    expect(changed.status).toBe(409);
    expect((await ask({ ...FIRST_TURN, startKey: "5a000000-0000-4000-8000-000000000009" })).status).toBe(429);
    expect(model).toHaveBeenCalledTimes(1);
  });

  it("doesn't say a question wasn't sent when it can't look it up at the limit", async () => {
    options = { trace, limiter: createTurnLimiter({ person: 1 }) };
    plays(SIX);
    await ask();
    store.find.mockRejectedValueOnce(new ConversationStoreFault("down"));
    const response = await ask();
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toContain("wasn’t sent");
  });

  it("says a question is still running when it is asked again at a limit, and starts nothing", async () => {
    const limits = [{ person: 1 }, { venue: 1 }, { atOnce: 1 }];
    for (const [index, limit] of limits.entries()) {
      options = { trace, limiter: createTurnLimiter(limit) };
      const first = { ...FIRST_TURN, startKey: `5a000000-0000-4000-8000-00000000001${index}` };
      let finish!: (step: ModelStep) => void;
      const id = await deriveConversationId(OWNER, first.startKey);
      const model = assistant(() => new Promise((resolve) => { finish = resolve; }), () => ({ ...placedContext(), conversation: { id, turn: 1 } }));
      const running = ask(first);
      await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
      const again = await ask(first);
      expect(again.status).toBe(409);
      expect(await again.json()).toMatchObject({ code: "in_progress" });
      const changed = await ask({ ...first, message: "Something else." });
      expect(changed.status).toBe(409);
      expect(await changed.json()).toMatchObject({ code: "changed" });
      finish(SIX);
      expect((await running).status).toBe(200);
      expect(model).toHaveBeenCalledTimes(1);
      __resetRateLimitForTests();
    }
  });

  it("gives back a finished turn from any point in a long chat, and counts none of the retries", async () => {
    options = { trace, limiter: createTurnLimiter({ person: 62, venue: 100 }) };
    const model = assistant(() => SIX);
    await ask();
    for (let turn = 2; turn <= 60; turn += 1) await ask(turnNumber(turn));
    for (let retry = 0; retry < 5; retry += 1) expect(await (await ask()).json()).toMatchObject({ replay: true, turn: { turn: 1 } });
    // Sixty turns were counted and the retries weren't, so two are left.
    expect((await ask(turnNumber(61))).status).toBe(200);
    expect((await ask(turnNumber(62))).status).toBe(200);
    expect((await ask(turnNumber(63))).status).toBe(429);
    expect(await (await ask(turnNumber(2))).json()).toMatchObject({ replay: true, turn: { turn: 2 } });
    expect(model).toHaveBeenCalledTimes(62);
  });

  it("runs nothing without a place when a finished chat is forgotten just before it is asked again", async () => {
    options = { trace, limiter: createTurnLimiter({ person: 1 }) };
    const model = plays(SIX, SIX);
    await ask();
    store.find.mockImplementationOnce(async (_scope, id) => {
      const known = { status: "answered" as const, requestHash: store.held.get(id)!.turns.get(1)!.requestHash, personText: "" };
      store.held.delete(id);
      return known;
    });
    expect((await ask()).status).toBe(429);
    // It was told that the question wasn't sent, so the chat stays forgotten and the same question can be asked again.
    expect(store.held.size).toBe(0);
    expect(model).toHaveBeenCalledTimes(1);
    __resetRateLimitForTests();
    expect(await (await ask()).json()).toMatchObject({ result: { kind: "answer", text: "Six." } });
    expect(model).toHaveBeenCalledTimes(2);
  });

  it("closes a turn that got no place when its chat can't be taken back", async () => {
    options = { trace, limiter: createTurnLimiter({ person: 1 }) };
    plays(SIX);
    await ask();
    store.find.mockImplementationOnce(async (_scope, id) => {
      const known = { status: "answered" as const, requestHash: store.held.get(id)!.turns.get(1)!.requestHash, personText: "" };
      store.held.delete(id);
      return known;
    });
    store.forget.mockRejectedValueOnce(new ConversationStoreFault("down"));
    expect((await ask()).status).toBe(429);
    expect(stored()).toMatchObject({ status: "failed" });
  });

  it("holds one place while a turn runs, and frees it after an answer, a refusal and a throw", async () => {
    options = { trace, limiter: createTurnLimiter({ atOnce: 1 }) };
    let finish!: (step: ModelStep) => void;
    assistant(() => new Promise((resolve) => { finish = resolve; }));
    const running = ask();
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    const busy = await ask({ ...FIRST_TURN, startKey: "5a000000-0000-4000-8000-000000000009" });
    expect(busy.status).toBe(429);
    expect(busy.headers.get("Retry-After")).toBe("5");
    finish(SIX);
    expect((await running).status).toBe(200);

    assistant(() => SIX, () => { throw new Error("context failed"); });
    expect((await ask(turnNumber(2))).status).toBe(503);
    expect(stored(2)).toMatchObject({ status: "failed" });
    store.begin.mockRejectedValueOnce(new Error("down"));
    await ask(turnNumber(3)).catch(() => {});
    expect((await ask(turnNumber(9))).status).toBe(409);
    plays(SIX);
    expect((await ask(turnNumber(3))).status).toBe(200);
  });
});

describe("deadline", () => {
  it("ends a turn whose provider hangs, stores it as failed, and asks nothing more", async () => {
    vi.stubEnv("TERROIR_AGENT_MODEL", "live");
    try {
      let cancelled = false;
      const fetchImpl = vi.fn<typeof fetch>((_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => { cancelled = true; reject(init.signal!.reason); });
      }));
      await live(fetchImpl);
      const response = await ask(FIRST_TURN, { deadlineMs: 40 });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ result: { kind: "failed", reason: "timed_out" }, message: TIMED_OUT });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(cancelled).toBe(true);
      expect(stored()).toMatchObject({ status: "failed", replyText: TIMED_OUT, proposalId: null });
      expect(trace.records).toEqual([expect.objectContaining({ mode: "live", model: "claude-test-1", outcome: "failed:timed_out", steps: 1 })]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("covers history and context too", async () => {
    assistant(() => SIX, never);
    expect(await (await ask(FIRST_TURN, { deadlineMs: 20 })).json()).toMatchObject({ result: { reason: "timed_out" } });
    store = resetConversationStore();
    store.history.mockImplementationOnce(never);
    plays(SIX);
    expect(await (await ask(FIRST_TURN, { deadlineMs: 20 })).json()).toMatchObject({ result: { reason: "timed_out" } });
    expect(stored()).toMatchObject({ status: "failed" });
  });

  it("still says stopped when the person's Stop came first", async () => {
    const controller = new AbortController();
    assistant(() => { controller.abort(); return never(); });
    expect(await (await ask(FIRST_TURN, { signal: controller.signal, deadlineMs: 5_000 })).json()).toMatchObject({ result: { reason: "stopped" } });
  });

  it("waits only so long for a write that hangs, and doesn't say that nothing was prepared", async () => {
    plays(LOOKUP, PROPOSE);
    rpc.mockImplementation(never);
    const body = await (await ask(FIRST_TURN, { writeMs: 20 })).json();
    expect(body.message).toBe(TURN_UNSURE_TEXT);
    expect(stored()).toMatchObject({ status: "failed", replyText: TURN_UNSURE_TEXT });
  });

  it("shows a proposal whose write was saved but never answered", async () => {
    plays(LOOKUP, PROPOSE);
    rpc.mockImplementation(never);
    view.mockImplementation((args) => ({ data: proposalView({ id: args.p_id, businessId: args.p_business_id, venueId: args.p_venue_id }), error: null }));
    expect(await (await ask(FIRST_TURN, { writeMs: 20 })).json()).toMatchObject({ result: { kind: "proposal" } });
  });

  it("says the simpler assistant prepared a proposal that was found again", async () => {
    plays(LOOKUP, PROPOSE);
    const plain = resolveAssistantMock();
    resolveAssistantMock.mockReturnValue({ ...plain, model: { ...plain.model,
      report: () => ({ mode: "live", model: null, fallback: "provider_error", simpler: true, costCents: 0 }) } });
    rpc.mockImplementation(never);
    view.mockImplementation((args) => ({ data: proposalView({ id: args.p_id, businessId: args.p_business_id, venueId: args.p_venue_id }), error: null }));
    const body = await (await ask(FIRST_TURN, { writeMs: 20 })).json();
    expect(body.result).toMatchObject({ kind: "proposal", simpler: true });
    expect(body.message.endsWith(SIMPLER_NOTICE)).toBe(true);
    expect(stored()).toMatchObject({ replyText: body.message });
  });

  it("says the turn took too long when its time ends while the writer is being made ready", async () => {
    plays(LOOKUP, PROPOSE);
    transportClientMock.mockImplementation(never);
    const body = await (await ask(FIRST_TURN, { deadlineMs: 40, writeMs: 500 })).json();
    expect(body).toMatchObject({ result: { kind: "failed", reason: "timed_out" }, message: TIMED_OUT });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("never sends a write that wasn't ready in time", async () => {
    plays(LOOKUP, PROPOSE);
    let ready!: (client: unknown) => void;
    transportClientMock.mockReturnValue(new Promise((resolve) => { ready = resolve; }));
    const body = await (await ask(FIRST_TURN, { writeMs: 20 })).json();
    expect(body.message).toContain("Send the same message again");
    ready({ rpc });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("a provider that can't be used", () => {
  it("falls back once, tells the person in the reply and the stored turn, and names the fault in the trace", async () => {
    vi.stubEnv("TERROIR_AGENT_MODEL", "live");
    try {
      const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ content: [{ type: "tool_use", id: "t1", name: "stock_adjust", input: {} }] }),
        { headers: { "content-type": "application/json" } }));
      await live(fetchImpl);
      const body = await (await ask({ ...FIRST_TURN, message: "What’s in stock?" })).json();
      expect(body.result).toMatchObject({ kind: "answer", simpler: true });
      expect(body.message.endsWith(` ${SIMPLER_NOTICE} ${ACCEPTED_NOTICE}`)).toBe(true);
      expect(stored()).toMatchObject({ status: "answered", replyText: body.message });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(trace.records).toEqual([expect.objectContaining({ mode: "live", fallback: "unoffered_tool", outcome: "answer", steps: 2 })]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("trace", () => {
  it("writes one line for an admitted turn and none for a replay or a refusal", async () => {
    plays(LOOKUP, PROPOSE);
    await ask();
    await ask();
    await ask({ ...FIRST_TURN, message: "Changed." });
    expect(trace.records).toEqual([{ event: "agent_turn", trace: expect.stringMatching(/^[0-9a-f]{12}$/), mode: "unknown", model: null, steps: 2,
      tools: [{ name: "catalog.find", ms: expect.any(Number) }], outcome: "proposal", fallback: null, evidence: expect.any(Number), costCents: 0 }]);
  });

  it("keeps planted words, keys and ids out of the server's own output", async () => {
    const planted = ["guest.person@example.test", "sk-test-0123456789abcdefghij", "9a000000-0000-4000-8000-00000000000a", "Planted Grand Reserve"];
    const text = planted.join(" ");
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      plays(LOOKUP, { kind: "say", text });
      await ask({ ...FIRST_TURN, message: text }, { trace: undefined });
      expect(log).toHaveBeenCalledTimes(1);
      const line = String(log.mock.calls[0][0]);
      expect(JSON.parse(line)).toMatchObject({ event: "agent_turn", outcome: "answer" });
      for (const value of [...planted, ...Object.values(OWNER), ISSUED, APPROVAL, PACKAGE, "Sample Reserve"]) expect(line).not.toContain(value);
    } finally {
      log.mockRestore();
    }
  });

  it("names the model of a turn that ended before it was asked anything", async () => {
    assistant(() => SIX, () => { throw new Error("context failed"); });
    const plain = resolveAssistantMock();
    resolveAssistantMock.mockReturnValue({ ...plain, model: { ...plain.model,
      report: () => ({ mode: "live", model: "claude-test-1", fallback: null, simpler: false, costCents: 0 }) } });
    await ask();
    expect(trace.records).toEqual([expect.objectContaining({ mode: "live", model: "claude-test-1", steps: 0, outcome: "error" })]);
  });

  it("records an error, and a sink that throws changes nothing", async () => {
    assistant(() => SIX, () => { throw new Error("context failed"); });
    expect((await ask()).status).toBe(503);
    expect(trace.records).toEqual([expect.objectContaining({ outcome: "error" })]);
    plays(SIX);
    expect((await ask(turnNumber(2), { trace: { write: () => { throw new Error("sink"); } } })).status).toBe(200);
  });
});

describe("a question the live model isn't asked", () => {
  it("is stored as refused, and a follow-up is taken only right after an accepted turn", async () => {
    const provider = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ content: [{ type: "text", text: "Four." }] })));
    const actual = await vi.importActual<typeof import("./assistant")>("./assistant");
    vi.stubEnv("TERROIR_AGENT_MODEL", "live");
    try {
      const say = async (turn: number, message: string) => {
        resolveAssistantMock.mockImplementation((client) => ({
          ...actual.resolveTurnAssistant(client, { tools: fakeTools(), providerConfig: CONFIG, policyPort, fetchImpl: provider, readNames: readSampleNames })!, buildContext: async () => placedContext(turn) }));
        return (await ask({ ...(turn === 1 ? FIRST_TURN : turnNumber(turn)), message })).json();
      };
      expect(await say(1, "Can my pregnant guest have the Sample Reserve?")).toMatchObject({ result: { kind: "refused", reason: "question_not_taken" } });
      expect(stored()).toMatchObject({ status: "answered", resultKind: "refused" });
      expect(await say(2, "And the Sample Reserve?")).toMatchObject({ result: { kind: "refused" } });
      expect(provider).not.toHaveBeenCalled();
      expect(await say(3, "How many Sample Reserve are left?")).toMatchObject({ result: { kind: "answer", accepted: true }, message: expect.stringMatching(/Taken as a stock question\.$/) });
      expect(await say(4, "And the Sample Reserve?")).toMatchObject({ result: { kind: "answer" } });

      // Whatever failed in between may have been a question to refuse.
      store.history.mockRejectedValueOnce(new Error("down"));
      await say(5, "She is pregnant. Is it safe?").catch(() => null);
      expect(stored(5)).toMatchObject({ status: "failed" });
      expect(await say(6, "And the Sample Reserve?")).toMatchObject({ result: { kind: "refused" } });
      expect(provider).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
