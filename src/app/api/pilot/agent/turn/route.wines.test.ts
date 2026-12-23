import { beforeEach, describe, expect, it, vi } from "vitest";

import { IDS, fakeClient, grant, world } from "@/adapters/agents/context/fake-client.test-helper";
import { createGuidedDemoModel } from "@/adapters/agents/demo-model";
import { toolsWith } from "@/adapters/agents/demo-model/wine-finder/wine-tools.test-helper";
import { WINE_FACTS_NOTICE } from "@/domains/agents/conversation/read-labels";
import { wine } from "@/domains/wine-knowledge/wines.test-helper";
import { conversationStores, resetConversationStore } from "./conversation-store.test-helper";

const createClientMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock, createClientWithTransport: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ requireSupabasePublicConfig: () => ({ url: "http://127.0.0.1:58321", publishableKey: "test" }) }));
vi.mock("@/adapters/agents/conversation-store", async (importOriginal) =>
  (await import("./conversation-store.test-helper")).mockedStoreModule(importOriginal as never));
/** The real route, context and guided assistant over synthetic wines; the fake client does not model the stock ledger. */
vi.mock("./assistant", async (original) => {
  const real = await original<typeof import("./assistant")>();
  return { ...real, resolveTurnAssistant: (client: Parameters<typeof real.resolveTurnAssistant>[0]) =>
    real.resolveTurnAssistant(client, { model: createGuidedDemoModel(), tools: toolsWith(CELLAR) }) };
});

import { POST } from "./route";

const CELLAR = [wine(1, { wineName: "Hill Red" }, { style: "red", body: "full" }), wine(2, { wineName: "Alp White" }, { style: "white" })];
const ask = async (message: string, after?: string) => {
  const response = await POST(new Request(`http://127.0.0.1:3140/api/pilot/agent/turn?businessId=${IDS.business}&venueId=${IDS.venue}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...(after ? { conversationId: after, turn: 2 } : { startKey: "5a000000-0000-4000-8000-0000000000e3", turn: 1 }), message, screen: { route: "/pilot/stock" } }),
  }));
  return { status: response.status, body: await response.json() };
};

beforeEach(() => {
  vi.clearAllMocks();
  resetConversationStore();
  createClientMock.mockResolvedValue(fakeClient(world([grant({ can_receive: true })]), { userId: IDS.user }).client);
});

describe("asking for a wine through POST /api/pilot/agent/turn", () => {
  it("answers from recorded facts, cites them, and stores the reply marked as using them", async () => {
    const { status, body } = await ask("What goes with lamb?");
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.message).toContain("Hill Red");
    expect(body.result).toMatchObject({ kind: "answer", grounded: true });
    expect(JSON.stringify(body.result.evidence)).toContain(CELLAR[0].evidence[0].assertionId);
    const [stored] = [...conversationStores.current.held.values()][0].turns.values();
    expect(stored.replyText).toBe(body.message);
    expect(stored.replyText!.endsWith(WINE_FACTS_NOTICE)).toBe(true);
  });

  it("does not mark the guided assistant's next reply, which read no wine facts", async () => {
    const first = await ask("What goes with lamb?");
    const { status, body } = await ask("What can you do?", first.body.conversation.id);
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.message).not.toContain(WINE_FACTS_NOTICE);
  });

  it("names no wine when the question is about an allergy", async () => {
    const { body } = await ask("Which red is safe for a guest with a nut allergy?");
    expect(body.message).toContain("Check the label or ask the producer");
    expect(body.message).not.toContain("Hill Red");
  });
});
