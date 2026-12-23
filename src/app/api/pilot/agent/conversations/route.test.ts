import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { listConversations } from "@/components/pilot-assistant/assistant-api";
import type { StoredChat } from "@/domains/agents/conversation";
import { FAKE_BUSINESS_A, FAKE_BUSINESS_B, FAKE_VENUE_A1, FAKE_VENUE_B1, fakeScopeClient } from "@/test/fixtures/pilot-scope-client";
import { resetConversationStore, type MemoryConversationStore } from "../turn/conversation-store.test-helper";
import { ISSUED, START_KEY } from "../turn/turn-route.test-helper";

const createClientMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock }));
vi.mock("@/adapters/agents/conversation-store", async (importOriginal) =>
  (await import("../turn/conversation-store.test-helper")).mockedStoreModule(importOriginal as never));

import * as route from "./route";

const HERE = { businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 };
const CHATS: StoredChat[] = [{ id: ISSUED, startKey: START_KEY, createdAt: "2026-12-20T10:00:00.000Z", lastTurn: 2, firstQuestion: "What is in stock?" }];
const statuses: number[] = [];
let store: MemoryConversationStore;
beforeEach(() => {
  statuses.length = 0;
  store = resetConversationStore();
  store.list.mockResolvedValue(CHATS);
  createClientMock.mockResolvedValue(fakeScopeClient());
  // The sheet's own request reaches the route, with nothing written by hand in between.
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const response = await route.GET(new Request(`http://localhost${url}`, init));
    statuses.push(response.status);
    return response;
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("the /api/pilot/agent/conversations route", () => {
  it("answers GET only", () => expect(Object.keys(route)).toEqual(["GET"]));

  it("gives the assistant a chat list it can read", async () => {
    expect(await listConversations({ scope: HERE })).toEqual({ kind: "ok", data: CHATS });
    expect(statuses).toEqual([200]);
  });

  it("refuses a signed-out person and a venue the person has no access to, before reading chats", async () => {
    store.list.mockClear();
    expect((await listConversations({ scope: { businessId: FAKE_BUSINESS_B, venueId: FAKE_VENUE_B1 } })).kind).not.toBe("ok");
    createClientMock.mockResolvedValue(fakeScopeClient({ user: null }));
    expect((await listConversations({ scope: HERE })).kind).not.toBe("ok");
    expect(statuses).toEqual([403, 401]);
    expect(store.list).not.toHaveBeenCalled();
  });
});
