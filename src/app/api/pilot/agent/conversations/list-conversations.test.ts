import { beforeEach, describe, expect, it, vi } from "vitest";

import { ConversationStoreFault } from "@/adapters/agents/conversation-store";
import { CHAT_LIST_LIMIT, deriveConversationId, type StoredChat } from "@/domains/agents/conversation";
import { REQUEST_STORE } from "@/lib/observability/note-failure";
import { FAKE_BUSINESS_A, FAKE_BUSINESS_B, FAKE_VENUE_A1, FAKE_VENUE_B1, fakeScopeClient } from "@/test/fixtures/pilot-scope-client";
import { resetConversationStore, type MemoryConversationStore } from "../turn/conversation-store.test-helper";
import { ISSUED, OWNER, START_KEY } from "../turn/turn-route.test-helper";

const createClientMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock }));
vi.mock("@/adapters/agents/conversation-store", async (importOriginal) =>
  (await import("../turn/conversation-store.test-helper")).mockedStoreModule(importOriginal as never));

import { listConversations } from "./list-conversations";

const SCOPE = { businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 };
const list = (query = "") => listConversations(new Request(`http://127.0.0.1:3140/api/pilot/agent/conversations${query}`));
const chat = (id: string, firstQuestion: string): StoredChat =>
  ({ id, startKey: START_KEY, createdAt: "2026-12-20T10:00:00.000Z", lastTurn: 2, firstQuestion });

let store: MemoryConversationStore;

beforeEach(() => {
  vi.clearAllMocks();
  store = resetConversationStore();
  createClientMock.mockResolvedValue(fakeScopeClient());
});

describe("listConversations", () => {
  it("returns the caller's chats in the selected venue, uncached", async () => {
    store.list.mockResolvedValue([chat(ISSUED, "What is in stock?")]);
    const response = await list();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ scope: SCOPE, conversations: [chat(ISSUED, "What is in stock?")] });
    expect(store.list).toHaveBeenCalledWith(SCOPE, CHAT_LIST_LIMIT);
  });

  it("answers an empty list when there are none", async () => {
    expect(await (await list()).json()).toEqual({ scope: SCOPE, conversations: [] });
  });

  it("drops a chat of another person or venue, whatever the database returned", async () => {
    const otherPerson = await deriveConversationId({ ...OWNER, userId: "50000000-0000-0000-0000-0000000000ff" }, START_KEY);
    const otherVenue = await deriveConversationId({ ...OWNER, venueId: "20000000-0000-0000-0000-000000000009" }, START_KEY);
    store.list.mockResolvedValue([chat(otherPerson, "Someone else's."), chat(ISSUED, "Mine."), chat(otherVenue, "Elsewhere.")]);
    const text = await (await list()).text();
    expect(JSON.parse(text).conversations).toEqual([chat(ISSUED, "Mine.")]);
    expect(text).not.toMatch(/Someone else|Elsewhere/);
  });

  it("answers 401 signed out and 403 for a venue the person has no grant in, without reading", async () => {
    createClientMock.mockResolvedValue(fakeScopeClient({ user: null }));
    expect((await list()).status).toBe(401);
    createClientMock.mockResolvedValue(fakeScopeClient());
    expect((await list(`?businessId=${FAKE_BUSINESS_B}&venueId=${FAKE_VENUE_B1}`)).status).toBe(403);
    expect(store.list).not.toHaveBeenCalled();
  });

  it("answers 503 in plain words when the store fails, and notes the failure", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fault = new ConversationStoreFault("offline"), observed = { noted: null, upstream: null };
    vi.stubGlobal(REQUEST_STORE as unknown as string, { getStore: () => observed });
    store.list.mockRejectedValue(fault);
    const response = await list();
    vi.unstubAllGlobals();
    log.mockRestore();
    expect(response.status).toBe(503);
    expect((await response.json()).message).toMatch(/\w/);
    expect(observed.noted).toMatchObject({ error: fault });
  });
});
