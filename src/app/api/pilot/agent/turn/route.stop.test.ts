import { beforeEach, describe, expect, it, vi } from "vitest";

import { proposalView } from "@/domains/agents/proposal-view.test-helper";
import { ConversationStoreFault } from "@/adapters/agents/conversation-store";
import { STALE_PENDING_MS, TURN_UNSURE_TEXT, type ModelStep } from "@/domains/agents/conversation";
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

  it("sends nothing when Stop comes while the writer is being made ready", async () => {
    const controller = new AbortController();
    assistant([LOOKUP, PROPOSE]);
    transportClientMock.mockImplementation(async () => { controller.abort(); return { rpc }; });
    await ask(FIRST_TURN, controller.signal);
    expect(rpc).not.toHaveBeenCalled();
    expect(store.held.get(ISSUED)!.turns.get(1)).toMatchObject({ status: "failed", replyText: STOPPED_TEXT, proposalId: null });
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

describe("POST /api/pilot/agent/turn: a turn run again after its first attempt was lost", () => {
  const view = vi.fn<(args: { p_id: string; p_business_id: string; p_venue_id: string }) => { data: unknown; error: unknown }>();

  /** The first attempt wrote its proposal, but storing the turn failed; then the wait before it may run again passes. */
  async function loseFirstAttempt() {
    assistant([LOOKUP, PROPOSE]);
    store.complete.mockRejectedValueOnce(new ConversationStoreFault("down"));
    expect((await ask(FIRST_TURN)).status).toBe(503);
    store.clock.now += STALE_PENDING_MS;
    createClientMock.mockImplementation(async () => ({ ...fakeScopeClient(), rpc: async (name: string, args: never) => {
      expect(name).toBe("pilot_agent_view_proposal");
      return view(args);
    } }));
    return rpc.mock.calls[0][1].p_id;
  }
  const stoppedAgain = () => {
    const controller = new AbortController();
    const model = assistant([LOOKUP, PROPOSE], () => controller.abort());
    return { model, run: ask(FIRST_TURN, controller.signal) };
  };
  const stored = () => store.held.get(ISSUED)!.turns.get(1);

  it("stores and shows the proposal the first attempt made, and asks the model nothing", async () => {
    const proposalId = await loseFirstAttempt();
    view.mockImplementation((args) => ({ data: proposalView({ id: args.p_id, businessId: args.p_business_id, venueId: args.p_venue_id }), error: null }));
    const { model, run } = stoppedAgain();
    expect(await (await run).json()).toMatchObject({ result: { kind: "proposal", proposal: { id: proposalId } } });
    expect(model).not.toHaveBeenCalled();
    expect(stored()).toMatchObject({ status: "answered", resultKind: "proposal", proposalId });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("says nothing was prepared only when the database has no such proposal", async () => {
    await loseFirstAttempt();
    view.mockReturnValue({ data: null, error: { code: "42501", message: "STOCK_PERMISSION_DENIED" } });
    await stoppedAgain().run;
    expect(stored()).toMatchObject({ status: "failed", replyText: STOPPED_TEXT });
  });

  it("points to Today when it couldn't be looked up", async () => {
    await loseFirstAttempt();
    view.mockReturnValue({ data: null, error: { code: "57014", message: "timeout" } });
    await stoppedAgain().run;
    expect(stored()).toMatchObject({ status: "failed", replyText: TURN_UNSURE_TEXT, proposalId: null });
    expect(TURN_UNSURE_TEXT).not.toContain("Nothing was prepared");
  });

  // The first attempt's proposal may still land, whatever became of the second one.
  it.each([
    ["turned down for now", { code: "40001", message: "not now" }], ["refused", { code: "P0001", message: "STOCK_OPERATION_CONFLICT" }],
  ])("points to Today when the second try is %s and the first one can't be looked up", async (_name, error) => {
    await loseFirstAttempt();
    view.mockReturnValueOnce({ data: null, error: { code: "42501", message: "STOCK_PERMISSION_DENIED" } });
    view.mockReturnValue({ data: null, error: { code: "57014", message: "timeout" } });
    rpc.mockImplementation((async () => ({ data: null, error })) as never);
    assistant([LOOKUP, PROPOSE]);
    expect((await (await ask(FIRST_TURN)).json()).message).toBe(TURN_UNSURE_TEXT);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(stored()).toMatchObject({ status: "failed", replyText: TURN_UNSURE_TEXT, proposalId: null });
  });

  it("still says why the second try was refused when no first proposal exists", async () => {
    await loseFirstAttempt();
    view.mockReturnValue({ data: null, error: { code: "42501", message: "STOCK_PERMISSION_DENIED" } });
    rpc.mockImplementation((async () => ({ data: null, error: { code: "P0001", message: "STOCK_OPERATION_CONFLICT" } })) as never);
    assistant([LOOKUP, PROPOSE]);
    expect(await (await ask(FIRST_TURN)).json()).toMatchObject({ result: { kind: "refused", reason: "STOCK_OPERATION_CONFLICT" } });
  });

  it("points to Today, and asks the model nothing, when it couldn't be looked up and the model would only have answered", async () => {
    await loseFirstAttempt();
    view.mockReturnValue({ data: null, error: { code: "57014", message: "timeout" } });
    const model = assistant([{ kind: "say", text: "There are six." }]);
    const response = await ask(FIRST_TURN);
    expect(await response.json()).toMatchObject({ result: { kind: "failed" }, message: TURN_UNSURE_TEXT });
    expect(model).not.toHaveBeenCalled();
    expect(stored()).toMatchObject({ status: "failed", replyText: TURN_UNSURE_TEXT });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/pilot/agent/turn: a proposal whose reply was lost", () => {
  const view = vi.fn<(args: { p_id: string; p_business_id: string; p_venue_id: string }) => { data: unknown; error: unknown }>();
  const stored = () => store.held.get(ISSUED)!.turns.get(1);

  beforeEach(() => {
    assistant([LOOKUP, PROPOSE]);
    createClientMock.mockImplementation(async () => ({ ...fakeScopeClient(), rpc: async (_name: string, args: never) => view(args) }));
    rpc.mockRejectedValue(new Error("connection lost"));
  });

  it("is found again, stored and shown", async () => {
    view.mockImplementation((args) => ({ data: proposalView({ id: args.p_id, businessId: args.p_business_id, venueId: args.p_venue_id }), error: null }));
    const body = await (await ask(FIRST_TURN)).json();
    const proposalId = rpc.mock.calls[0][1].p_id;
    expect(body).toMatchObject({ result: { kind: "proposal", proposal: { id: proposalId } } });
    expect(body.message).not.toContain("Send the same message again");
    expect(stored()).toMatchObject({ status: "answered", resultKind: "proposal", proposalId });
  });

  // The write may still be saved after the lookup, so finding nothing proves nothing.
  it.each([
    ["the connection was lost", () => Promise.reject(new Error("connection lost"))],
    ["the socket broke while sending", () => Promise.reject(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }))],
    ["the broken socket is handed back as an answer", async () => ({ data: null, error: { code: "EPIPE", message: "write EPIPE" } })],
    ["an operator stepped in", async () => ({ data: null, error: { code: "57000", message: "operator intervention" } })],
    ["the server was shut down", async () => ({ data: null, error: { code: "57P01", message: "terminating connection" } })],
    ["the code names no error", async () => ({ data: null, error: { code: "01000", message: "warning" } })],
    ["the client says the request failed", async () => ({ data: null, error: { code: "", message: "TypeError: fetch failed" } })],
    ["a gateway answered for the database", async () => ({ data: null, error: { message: "Bad gateway" } })],
    ["the database lost its own connection", async () => ({ data: null, error: { code: "08006", message: "connection failure" } })],
    ["the database couldn't say how it ended", async () => ({ data: null, error: { code: "40003", message: "statement completion unknown" } })],
    ["the answer couldn't be read", async () => ({ data: { id: 1 }, error: null })],
    ["a gateway made up a code of five digits", async () => ({ data: null, error: { code: "50400", message: "Gateway timeout" } })],
    ["the code is one nobody checked", async () => ({ data: null, error: { code: "03000", message: "statement not complete" } })],
    ["the code is a number", async () => ({ data: null, error: { code: 40001, message: "not now" } })],
  ])("points to Today when %s and no such proposal is found yet", async (_name, answer) => {
    rpc.mockImplementation(answer as never);
    view.mockReturnValue({ data: null, error: { code: "42501", message: "STOCK_PERMISSION_DENIED" } });
    expect((await (await ask(FIRST_TURN)).json()).message).toBe(TURN_UNSURE_TEXT);
    expect(stored()).toMatchObject({ status: "failed", replyText: TURN_UNSURE_TEXT, proposalId: null });
  });

  it.each(["40001", "40P01", "55P03", "57014", "P0001", "42501", "22023", "23505"])("asks for the same message again when the database itself turned the write down (%s)", async (code) => {
    rpc.mockImplementation((async () => ({ data: null, error: { code, message: "not now" } })) as never);
    view.mockReturnValue({ data: null, error: { code: "42501", message: "STOCK_PERMISSION_DENIED" } });
    expect((await (await ask(FIRST_TURN)).json()).message).toContain("Send the same message again");
    expect(stored()).toMatchObject({ status: "failed", proposalId: null });
  });

  it.each(["40001", "57014"])("keeps to that (%s) when the look-up afterwards can't be read", async (code) => {
    rpc.mockImplementation((async () => ({ data: null, error: { code, message: "not now" } })) as never);
    view.mockReturnValue({ data: null, error: { code: "57014", message: "timeout" } });
    expect((await (await ask(FIRST_TURN)).json()).message).toContain("Send the same message again");
  });

  it("points to Today when it can't be looked up", async () => {
    view.mockReturnValue({ data: null, error: { code: "57014", message: "timeout" } });
    expect((await (await ask(FIRST_TURN)).json()).message).toBe(TURN_UNSURE_TEXT);
    expect(stored()).toMatchObject({ status: "failed", replyText: TURN_UNSURE_TEXT });
  });

  it("isn't looked for when nothing was sent", async () => {
    transportClientMock.mockRejectedValue(new Error("no session"));
    await ask(FIRST_TURN);
    expect(view).not.toHaveBeenCalled();
    expect(stored()).toMatchObject({ status: "failed", proposalId: null });
  });
});
