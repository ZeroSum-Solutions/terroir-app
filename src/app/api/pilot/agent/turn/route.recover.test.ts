import { beforeEach, describe, expect, it, vi } from "vitest";

import { ConversationStoreFault } from "@/adapters/agents/conversation-store";
import { proposalView } from "@/domains/agents/proposal-view.test-helper";
import { STALE_PENDING_MS, deriveTurnIdentity } from "@/domains/agents/conversation";
import { FAKE_BUSINESS_A, FAKE_VENUE_A1, fakeScopeClient } from "@/test/fixtures/pilot-scope-client";
import { resetConversationStore, type MemoryConversationStore } from "./conversation-store.test-helper";
import { FIRST_TURN, ISSUED, OWNER } from "./turn-route.test-helper";

const createClientMock = vi.hoisted(() => vi.fn());
const transportClientMock = vi.hoisted(() => vi.fn());
const resolveAssistantMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock, createClientWithTransport: transportClientMock }));
vi.mock("@/lib/supabase/config", () => ({ requireSupabasePublicConfig: () => ({ url: "http://127.0.0.1:58321", publishableKey: "test" }) }));
vi.mock("./assistant", () => ({ resolveTurnAssistant: resolveAssistantMock }));
vi.mock("@/adapters/agents/conversation-store", async (importOriginal) =>
  (await import("./conversation-store.test-helper")).mockedStoreModule(importOriginal as never));

import { NOT_CHECKED_TEXT, TURN_NEVER_FINISHED_TEXT } from "./recover-turn";
import { POST } from "./route";

const SCOPE = { businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 };
const HASH = "b".repeat(64);
const NOTHING = { data: null, error: { code: "42501", message: "STOCK_PERMISSION_DENIED" } };
const recover = (over: object = {}) => POST(new Request("http://127.0.0.1:3140/api/pilot/agent/turn", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversationId: ISSUED, turn: 1, recover: true, ...over }) }));

let store: MemoryConversationStore;
const stored = () => store.held.get(ISSUED)!.turns.get(1)!;

/** A turn whose screen nobody has any more: only its words and the hash of the whole request are stored. */
beforeEach(async () => {
  vi.clearAllMocks();
  store = resetConversationStore();
  createClientMock.mockResolvedValue(fakeScopeClient({ rpc: NOTHING }));
  await store.begin(SCOPE, { conversationId: ISSUED, startKey: FIRST_TURN.startKey, turn: 1, requestHash: HASH, personText: FIRST_TURN.message });
  store.begin.mockClear();
  store.clock.now += STALE_PENDING_MS;
});

describe("POST /api/pilot/agent/turn with recover: an unfinished turn is ended, never run again", () => {
  it("closes a lost turn that prepared nothing, under the hash it was stored with and without the assistant", async () => {
    const response = await recover();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ scope: SCOPE, conversation: { id: ISSUED, turn: 1 },
      result: { kind: "failed", reason: "timed_out" }, message: TURN_NEVER_FINISHED_TEXT });
    expect(store.begin).toHaveBeenCalledWith(SCOPE, { conversationId: ISSUED, startKey: null, turn: 1, requestHash: HASH, personText: FIRST_TURN.message });
    expect(stored()).toMatchObject({ status: "failed", replyText: TURN_NEVER_FINISHED_TEXT, proposalId: null, personText: FIRST_TURN.message });
    expect(resolveAssistantMock).not.toHaveBeenCalled();
    expect(transportClientMock).not.toHaveBeenCalled();
  });

  it("returns the proposal that the lost attempt made", async () => {
    const { proposalId, operationKey } = await deriveTurnIdentity({ place: OWNER, actor: OWNER, conversation: { id: ISSUED, turn: 1 } });
    createClientMock.mockResolvedValue(fakeScopeClient({ rpc: { data: proposalView({ id: proposalId, operationKey }), error: null } }));
    const body = await (await recover()).json();
    expect(body).toMatchObject({ result: { kind: "proposal", proposal: { id: proposalId } } });
    expect(stored()).toMatchObject({ status: "answered", resultKind: "proposal", proposalId, replyText: body.message });
    // A second look returns the same stored turn, and nothing is made twice.
    expect(await (await recover()).json()).toMatchObject({ replay: true, turn: { status: "answered", proposalId } });
    expect(transportClientMock).not.toHaveBeenCalled();
  });

  it("leaves the turn unfinished when the proposal can't be looked up, and ends it once it can", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    createClientMock.mockResolvedValue(fakeScopeClient({ rpc: { data: null, error: { code: "XX000", message: "down" } } }));
    const response = await recover();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ message: NOT_CHECKED_TEXT });
    expect(stored().status).toBe("pending");
    expect(store.complete).not.toHaveBeenCalled();
    log.mockRestore();

    createClientMock.mockResolvedValue(fakeScopeClient({ rpc: NOTHING }));
    expect((await (await recover()).json()).code).toBe("in_progress");
    store.clock.now += STALE_PENDING_MS;
    expect((await (await recover()).json()).message).toBe(TURN_NEVER_FINISHED_TEXT);
    expect(stored().status).toBe("failed");
  });

  it("leaves a turn alone that may still be running", async () => {
    store.clock.now -= 1;
    const response = await recover();
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("in_progress");
    expect(stored().status).toBe("pending");
  });

  it("finds nothing for another turn, and reads nothing from a body that mixes a question in", async () => {
    expect((await recover({ turn: 2 })).status).toBe(409);
    expect((await recover({ conversationId: "90000000-0000-4000-8000-000000000009" })).status).toBe(409);
    expect((await recover({ message: "Receive six." })).status).toBe(400);
    expect(store.begin).not.toHaveBeenCalled();
  });

  it("answers 503 when the store is down, and keeps the turn as it was", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    store.complete.mockRejectedValueOnce(new ConversationStoreFault("down"));
    expect((await recover()).status).toBe(503);
    expect(stored().status).toBe("pending");
    vi.restoreAllMocks();
  });
});
