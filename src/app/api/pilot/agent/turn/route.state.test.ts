import { beforeEach, describe, expect, it, vi } from "vitest";

import { ConversationStoreFault } from "@/adapters/agents/conversation-store";
import { proposalView } from "@/domains/agents/proposal-view.test-helper";
import { ADMISSION_REFUSALS, ConversationRefusal, STALE_PENDING_MS, requestHash } from "@/domains/agents/conversation";
import { READ_NOTICES } from "@/domains/agents/conversation/read-labels";
import { APPROVAL, PACKAGE, fakeTools, scriptedModel } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { FAKE_BUSINESS_A, FAKE_VENUE_A1, fakeScopeClient } from "@/test/fixtures/pilot-scope-client";
import { resetConversationStore, type MemoryConversationStore } from "./conversation-store.test-helper";
import { FIRST_TURN, ISSUED, placedContext } from "./turn-route.test-helper";

const createClientMock = vi.hoisted(() => vi.fn());
const transportClientMock = vi.hoisted(() => vi.fn());
const resolveAssistantMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock, createClientWithTransport: transportClientMock }));
vi.mock("@/lib/supabase/config", () => ({ requireSupabasePublicConfig: () => ({ url: "http://127.0.0.1:58321", publishableKey: "test" }) }));
vi.mock("./assistant", () => ({ resolveTurnAssistant: resolveAssistantMock }));
vi.mock("@/adapters/agents/conversation-store", async (importOriginal) =>
  (await import("./conversation-store.test-helper")).mockedStoreModule(importOriginal as never));

import { POST } from "./route";

const post = (body: unknown) => new Request("http://127.0.0.1:3140/api/pilot/agent/turn", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const SIX = { kind: "receive.commit", approvalId: APPROVAL, packageId: PACKAGE, packageCount: "6", sourceRef: "DEL-6" };
const next = (turn: number, message = `Message ${turn}.`) => ({ ...FIRST_TURN, startKey: undefined, conversationId: ISSUED, turn, message });
const SCOPE = { businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 };
/** A proposal may name only a pair a tool returned in the same turn, so each proposing turn looks the wine up first. */
const LOOKUP = { kind: "tool", callId: "c1", name: "catalog.find", input: { query: "Sample Reserve" } };

let store: MemoryConversationStore;
let models: ReturnType<typeof scriptedModel>[];
let build: ReturnType<typeof vi.fn>;
let writer: { rpc: ReturnType<typeof vi.fn> };

/** Every request gets a fresh scripted model; `models` keeps them in order. */
function configure(script: unknown[] = [{ kind: "say", text: "Noted." }], buildContext?: (request: { conversation: { turn: number } }) => Promise<unknown>) {
  build = vi.fn(buildContext ?? (async (request) => placedContext(request.conversation.turn)));
  resolveAssistantMock.mockImplementation(() => {
    const model = scriptedModel(script);
    models.push(model);
    return { model, tools: fakeTools(), buildContext: build };
  });
}

/** Turn 1 and then each later turn answered in order, each with its own reply. */
async function answered(count: number) {
  for (let turn = 1; turn <= count; turn += 1) {
    configure([{ kind: "say", text: `Reply ${turn}.` }]);
    const body = turn === 1 ? { ...FIRST_TURN, message: "Message 1." } : next(turn);
    expect((await POST(post(body))).status).toBe(200);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  store = resetConversationStore();
  models = [];
  createClientMock.mockResolvedValue(fakeScopeClient());
  writer = { rpc: vi.fn(async (_name: string, args: { p_id: string; p_business_id: string; p_venue_id: string; p_payload: { operationKey: string } }) => ({
    data: proposalView({ id: args.p_id, businessId: args.p_business_id, venueId: args.p_venue_id, operationKey: args.p_payload.operationKey }), error: null })) };
  transportClientMock.mockResolvedValue(writer);
  configure();
});

describe("POST /api/pilot/agent/turn: the turn is begun before any work", () => {
  it("stores the answered turn with its reply and result kind", async () => {
    configure([LOOKUP, { kind: "propose", intent: SIX }]);
    const body = await (await POST(post(FIRST_TURN))).json();
    expect(store.begin).toHaveBeenCalledWith(SCOPE, { conversationId: ISSUED, startKey: FIRST_TURN.startKey, turn: 1,
      requestHash: await requestHash(FIRST_TURN), personText: FIRST_TURN.message });
    expect(store.begin.mock.invocationCallOrder[0]).toBeLessThan(build.mock.invocationCallOrder[0]);
    expect(store.held.get(ISSUED)!.turns.get(1)).toMatchObject({ status: "answered", resultKind: "proposal",
      proposalId: body.result.proposal.id, replyText: body.message });
  });

  it("replays the same request from the store: no context, no model, no writer", async () => {
    configure([LOOKUP, { kind: "propose", intent: SIX }]);
    const first = await (await POST(post(FIRST_TURN))).json();
    expect(writer.rpc).toHaveBeenCalledTimes(1);
    const replay = await POST(post(FIRST_TURN));
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({
      scope: SCOPE, conversation: { id: ISSUED, turn: 1 }, replay: true, message: first.message,
      turn: { turn: 1, status: "answered", personText: FIRST_TURN.message, replyText: first.message, resultKind: "proposal", proposalId: first.result.proposal.id },
    });
    expect(build).toHaveBeenCalledTimes(1);
    expect(models[1].seen).toEqual([]);
    expect(writer.rpc).toHaveBeenCalledTimes(1);
    expect(transportClientMock).toHaveBeenCalledTimes(1);
    expect(store.complete).toHaveBeenCalledTimes(1);
  });

  it("replays a failed turn as failed, without running it again", async () => {
    configure([new Error("model down")]);
    const failed = await (await POST(post(FIRST_TURN))).json();
    expect(failed.result.kind).toBe("failed");
    const replay = await (await POST(post(FIRST_TURN))).json();
    expect(replay).toMatchObject({ replay: true, turn: { status: "failed", resultKind: "failed", replyText: failed.message } });
    expect(models[1].seen).toEqual([]);
  });

  it.each([
    ["changed", async () => { await answered(1); return post({ ...FIRST_TURN, message: "Something else." }); }],
    ["skipped", async () => { await answered(1); return post(next(3)); }],
    ["stale", async () => { await answered(2); store.held.get(ISSUED)!.turns.delete(1); return post(next(1, "Message 1.")); }],
    ["in_progress", async () => {
      await store.begin(SCOPE, { conversationId: ISSUED, startKey: FIRST_TURN.startKey, turn: 1, requestHash: await requestHash(FIRST_TURN), personText: FIRST_TURN.message });
      return post(FIRST_TURN);
    }],
  ] as const)("answers 409 for a %s turn before any context or model", async (outcome, request) => {
    const sent = await request();
    configure([LOOKUP, { kind: "propose", intent: SIX }]);
    const response = await POST(sent);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ code: outcome, message: ADMISSION_REFUSALS[outcome] });
    expect(build).not.toHaveBeenCalled();
    expect(models.at(-1)!.seen).toEqual([]);
    expect(transportClientMock).not.toHaveBeenCalled();
  });

  it("admits a pending turn again once its first attempt is presumed lost", async () => {
    await store.begin(SCOPE, { conversationId: ISSUED, startKey: FIRST_TURN.startKey, turn: 1, requestHash: await requestHash(FIRST_TURN), personText: FIRST_TURN.message });
    store.clock.now += STALE_PENDING_MS;
    // The database says that the first attempt prepared nothing, so the turn may run.
    createClientMock.mockResolvedValue(fakeScopeClient({ rpc: { data: null, error: { code: "42501", message: "STOCK_PERMISSION_DENIED" } } }));
    const response = await POST(post(FIRST_TURN));
    expect(response.status).toBe(200);
    expect(store.held.get(ISSUED)!.turns.get(1)!.status).toBe("answered");
  });
});

describe("POST /api/pilot/agent/turn: model history comes from the store", () => {
  it("sends the stored answered turns, oldest first, and only marks where a failed one was", async () => {
    await answered(2);
    configure([new Error("model down")]);
    expect((await (await POST(post(next(3)))).json()).result.kind).toBe("failed");
    configure([{ kind: "say", text: "Reply 4." }]);
    expect((await POST(post(next(4)))).status).toBe(200);
    expect(store.history).toHaveBeenLastCalledWith(SCOPE, ISSUED, 4);
    expect(models.at(-1)!.seen[0]).toEqual([
      { role: "user", text: "Message 1." }, { role: "assistant", text: "Reply 1." },
      { role: "user", text: "Message 2." }, { role: "assistant", text: "Reply 2.", unanswered: ["Message 3."] },
      { role: "user", text: "Message 4." },
    ]);
  });

  it("replays a labelled answer byte for byte, read sentence included", async () => {
    const first = await (await POST(post({ ...FIRST_TURN, message: "Message 1." }))).json();
    expect(first.message).toBe(`Noted.\n\n${READ_NOTICES.no_read}`);
    expect(store.held.get(ISSUED)!.turns.get(1)!.replyText).toBe(first.message);
    const replay = await (await POST(post({ ...FIRST_TURN, message: "Message 1." }))).json();
    expect(replay.replay).toBe(true);
    expect(replay.message).toBe(first.message);
    expect(replay.turn.replyText).toBe(first.message);
    expect(models[1].seen).toEqual([]);
  });

  it("gives the model only the words of a labelled earlier answer, while the store keeps the label", async () => {
    await answered(1);
    expect(store.held.get(ISSUED)!.turns.get(1)!.replyText).toBe(`Reply 1.\n\n${READ_NOTICES.no_read}`);
    configure([{ kind: "say", text: "Reply 2." }]);
    expect((await POST(post(next(2)))).status).toBe(200);
    expect(models.at(-1)!.seen[0]).toEqual([
      { role: "user", text: "Message 1." }, { role: "assistant", text: "Reply 1." }, { role: "user", text: "Message 2." },
    ]);
  });

  it("starts a new conversation with no history", async () => {
    await answered(1);
    expect(models[0].seen[0]).toEqual([{ role: "user", text: "Message 1." }]);
  });
});

describe("POST /api/pilot/agent/turn: failures close the turn", () => {
  it("marks the turn failed when building the context throws, and answers 503", async () => {
    configure(undefined, async () => { throw new Error("context read failed"); });
    expect((await POST(post(FIRST_TURN))).status).toBe(503);
    expect(store.held.get(ISSUED)!.turns.get(1)).toMatchObject({ status: "failed", replyText: null, resultKind: null, proposalId: null });
  });

  it("marks the turn failed when the built context does not match", async () => {
    configure(undefined, async () => placedContext(2));
    expect((await POST(post(FIRST_TURN))).status).toBe(503);
    expect(store.held.get(ISSUED)!.turns.get(1)!.status).toBe("failed");
  });

  it("answers 503 when the store cannot begin the turn, before any context", async () => {
    store.begin.mockRejectedValueOnce(new ConversationStoreFault("conversation_unavailable"));
    expect((await POST(post(FIRST_TURN))).status).toBe(503);
    expect(build).not.toHaveBeenCalled();
  });

  it("answers 409 when the store refuses the conversation", async () => {
    store.begin.mockRejectedValueOnce(new ConversationRefusal("unavailable"));
    const response = await POST(post(FIRST_TURN));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ message: "This conversation is not available here. Start a new conversation." });
  });

  it("answers 409 when the turn was closed by another request before it completed", async () => {
    store.complete.mockRejectedValueOnce(new ConversationRefusal("turn_closed"));
    const response = await POST(post(FIRST_TURN));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ message: "This message was already answered. Reload the conversation." });
  });
});
