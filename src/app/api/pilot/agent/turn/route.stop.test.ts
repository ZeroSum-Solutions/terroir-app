import { beforeEach, describe, expect, it, vi } from "vitest";

import { proposalView } from "@/domains/agents/proposal-view.test-helper";
import type { ModelStep } from "@/domains/agents/conversation";
import { APPROVAL, PACKAGE, fakeTools } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { fakeScopeClient } from "@/test/fixtures/pilot-scope-client";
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

const LOOKUP = { kind: "tool", callId: "c1", name: "catalog.find", input: {} } as ModelStep;
const PROPOSE = { kind: "propose", intent: { kind: "receive.commit", approvalId: APPROVAL, packageId: PACKAGE, packageCount: "6", sourceRef: "DEL-6" } } as ModelStep;
const STOPPED_TEXT = "This was stopped before it was answered. Nothing was prepared or changed.";

const ask = (body: unknown, signal?: AbortSignal) => POST(new Request("http://127.0.0.1:3140/api/pilot/agent/turn", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal }));

let store: MemoryConversationStore;
type ProposeArgs = { p_id: string; p_business_id: string; p_venue_id: string; p_payload: { operationKey: string } };
const rpc = vi.fn<(name: string, args: ProposeArgs) => Promise<{ data: unknown; error: null }>>();
const prepared = (args: ProposeArgs) => ({ data: proposalView({ id: args.p_id, businessId: args.p_business_id, venueId: args.p_venue_id,
  operationKey: args.p_payload.operationKey }), error: null });

/** The assistant plays `steps`; `before` runs as the model is asked for each one. */
function assistant(steps: ModelStep[], before: (index: number) => void = () => {}) {
  let index = 0;
  const next = vi.fn(async () => { before(index); return steps[index++]; });
  resolveAssistantMock.mockReturnValue({ model: { next }, tools: fakeTools(),
    buildContext: async ({ conversation }: { conversation: { turn: number } }) => placedContext(conversation.turn) });
  return next;
}

beforeEach(() => {
  vi.clearAllMocks();
  store = resetConversationStore();
  createClientMock.mockResolvedValue(fakeScopeClient());
  rpc.mockImplementation(async (_name, args) => prepared(args));
  transportClientMock.mockResolvedValue({ rpc });
});

describe("POST /api/pilot/agent/turn: Stop", () => {
  it("leaves no turn behind when the request was stopped before the turn began", async () => {
    const controller = new AbortController();
    const model = assistant([{ kind: "say", text: "Six." }]);
    createClientMock.mockImplementation(async () => { controller.abort(); return fakeScopeClient(); });
    const response = await ask(FIRST_TURN, controller.signal);
    expect(response.status).toBe(409);
    expect(store.begin).not.toHaveBeenCalled();
    expect(model).not.toHaveBeenCalled();
  });

  it("stores a stopped turn as failed with no writer call, and takes a different next question", async () => {
    const controller = new AbortController();
    assistant([LOOKUP, PROPOSE], (index) => { if (index === 1) controller.abort(); });
    await ask(FIRST_TURN, controller.signal);
    expect(transportClientMock).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    expect(store.held.get(ISSUED)).toMatchObject({ lastTurn: 1 });
    expect(store.held.get(ISSUED)!.turns.get(1)).toMatchObject({ status: "failed", replyText: STOPPED_TEXT, resultKind: "failed", proposalId: null });

    assistant([{ kind: "say", text: "Three are open." }]);
    const next = await ask({ conversationId: ISSUED, turn: 2, message: "Which bottles are open?", screen: { route: "/pilot/today" } });
    expect(next.status).toBe(200);
    expect(await next.json()).toMatchObject({ conversation: { id: ISSUED, turn: 2 }, result: { kind: "answer" } });
  });

  it("stores the proposal when Stop comes after its write began", async () => {
    const controller = new AbortController();
    assistant([LOOKUP, PROPOSE]);
    rpc.mockImplementation(async (_name, args) => { controller.abort(); return prepared(args); });
    await ask(FIRST_TURN, controller.signal);
    const proposalId = rpc.mock.calls[0][1].p_id;
    expect(store.held.get(ISSUED)!.turns.get(1)).toMatchObject({ status: "answered", resultKind: "proposal", proposalId });
  });
});
