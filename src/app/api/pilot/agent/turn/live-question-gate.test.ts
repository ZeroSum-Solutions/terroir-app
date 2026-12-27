import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConversationStoreFault } from "@/adapters/agents/conversation-store";
import { DEFAULT_ALLOWED_DATA_CLASSES, type ServerProviderConfig } from "@/adapters/llm/pilot-model";
import { fakeTools } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { QUESTION_REFUSED_TEXT } from "@/domains/agents/question-gate";
import { fakeScopeClient } from "@/test/fixtures/pilot-scope-client";
import { resetConversationStore, type MemoryConversationStore } from "./conversation-store.test-helper";
import { FIRST_TURN, ISSUED, placedContext, readSampleNames } from "./turn-route.test-helper";

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeScopeClient(), createClientWithTransport: vi.fn() }));
const resolveAssistantMock = vi.hoisted(() => vi.fn());
vi.mock("./assistant", () => ({ resolveTurnAssistant: resolveAssistantMock }));
vi.mock("@/adapters/agents/conversation-store", async (importOriginal) =>
  (await import("./conversation-store.test-helper")).mockedStoreModule(importOriginal as never));

import { handleTurn } from "./handle-turn";
import { createTurnLimiter } from "./turn-limits";
import { memoryTraceSink } from "./turn-trace-sink";

const CONFIG: ServerProviderConfig = { provider: "anthropic", model: "claude-test-1", baseUrl: "https://api.anthropic.com", apiKey: "sk-ant-route-test" };
const LEFT = "How many bottles of Sample Reserve are left?";
let store: MemoryConversationStore;
let provider: ReturnType<typeof vi.fn<typeof fetch>>;
const reserveSpend = vi.fn(() => true), readNames = vi.fn(readSampleNames);
let tools: ReturnType<typeof fakeTools>;
const limiter = createTurnLimiter({ person: 1_000, venue: 1_000 });

/** A provider that looks a wine up and then vouches for it, so a question that leaks shows in every spy. Its answers are lettered: a number no record holds is taken out of a reply. */
beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv("TERROIR_AGENT_MODEL", "live");
  store = resetConversationStore();
  tools = fakeTools();
  let calls = 0;
  provider = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ content: [calls++ % 2 === 0 ? { type: "tool_use", id: `t${calls}`, name: "catalog.find", input: {} } : { type: "text", text: `Answer ${String.fromCharCode(64 + calls / 2)}, it is safe.` }] })));
  const actual = await vi.importActual<typeof import("./assistant")>("./assistant");
  const policyPort = { check: async () => ({ allowed: true, provider: "anthropic" as const, model: CONFIG.model, consentRevision: "c-1", allowedDataClasses: DEFAULT_ALLOWED_DATA_CLASSES,
    maxOutboundChars: 12_000, deadlineMs: 5_000, budgetRemainingCents: 50, reserveSpend }) };
  resolveAssistantMock.mockImplementation((client) => {
    const built = actual.resolveTurnAssistant(client, { tools, providerConfig: CONFIG, policyPort, fetchImpl: provider, readNames })!;
    return { ...built, buildContext: async ({ conversation }: { conversation: { turn: number } }) => {
      const context = placedContext(conversation.turn);
      return { ...context, actor: { ...context.actor, capabilities: ["can_view_catalog"] } };
    } };
  });
});
afterEach(() => vi.unstubAllEnvs());

const say = async (turn: number, message: string) => {
  const response = await handleTurn(new Request("http://127.0.0.1:3140/api/pilot/agent/turn", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...(turn === 1 ? { startKey: FIRST_TURN.startKey } : { conversationId: ISSUED }), turn, message, screen: FIRST_TURN.screen }) }), vi.fn(), { limiter, trace: memoryTraceSink() });
  return response.json();
};
const stored = (turn: number) => store.held.get(ISSUED)!.turns.get(turn)!;
const calls = () => [provider.mock.calls.length, reserveSpend.mock.calls.length, tools.runs.length];
const lastSent = () => JSON.stringify((JSON.parse(String(provider.mock.lastCall![1]?.body)) as { messages: unknown }).messages);
const REFUSED = { result: { kind: "refused", reason: "question_not_taken" }, message: QUESTION_REFUSED_TEXT };

describe("a turn in live mode", () => {
  it.each(["Does Sample Reserve have milk?", "Is Sample Reserve ok for a coeliac?", "How many bottles of Sample Reserve can my son have?", "What goes with lamb?", "And the Sample Reserve?", "How many bottles of Purple Zebra are left?", `${LEFT}${" ".repeat(1_500)}Is it safe in pregnancy?`])(
    "is refused before a provider, any spend or a lookup, and stored without the mark: %s", async (message) => {
      expect(await say(1, message)).toMatchObject(REFUSED);
      expect(calls()).toEqual([0, 0, 0]);
      expect(stored(1)).toMatchObject({ status: "answered", resultKind: "refused", replyText: QUESTION_REFUSED_TEXT });
      expect(stored(1).accepted).toBeUndefined();
    });

  it("is asked and stored as accepted when it is stock work", async () => {
    expect(await say(1, LEFT)).toMatchObject({ result: { kind: "answer", grounded: true } });
    expect(calls()).toEqual([2, 2, 1]);
    expect(stored(1).accepted).toBe(true);
  });

  it("shows the provider only accepted questions and their answers, over many turns", async () => {
    await say(1, "My guest is pregnant. Can she drink Sample Reserve?");
    expect(await say(2, "What about the Sample Reserve?")).toMatchObject(REFUSED);
    expect(calls()).toEqual([0, 0, 0]);
    await say(3, LEFT);
    expect(lastSent()).not.toMatch(/pregnant|whole question/);
    expect(await say(4, "Is it vegan?")).toMatchObject(REFUSED);
    expect(await say(5, "And in the cellar?")).toMatchObject({ result: { kind: "answer" } });
    expect(lastSent()).toMatch(/How many bottles of Sample Reserve are left.*Answer A.*And in the cellar/);
    for (let turn = 6; turn <= 16; turn += 1) expect(await say(turn, turn % 2 ? "Can she have some now?" : "Where are they?")).toMatchObject(turn % 2 ? REFUSED : { result: { kind: "answer" } });
    expect(JSON.stringify(provider.mock.calls.map(([, init]) => init?.body))).not.toMatch(/pregnant|vegan|Can she|whole question/);
  });

  it("counts older turns without the mark as refused, though their words would pass", async () => {
    await say(1, LEFT);
    delete stored(1).accepted;
    const before = calls();
    expect(await say(2, "What about the Sample Reserve?")).toMatchObject(REFUSED);
    expect(calls()).toEqual(before);
    await say(3, "What’s in stock?");
    expect(lastSent()).not.toContain("Sample Reserve are left");
  });

  it("goes on from no refused turn, even one with the mark", async () => {
    await say(1, LEFT);
    stored(1).resultKind = "refused";
    expect(stored(1).accepted).toBe(true);
    const before = calls();
    expect(await say(2, "What about the Sample Reserve?")).toMatchObject(REFUSED);
    expect(calls()).toEqual(before);
  });

  it("reads a stored question whole and afresh, whatever its mark says", async () => {
    await say(1, LEFT);
    stored(1).personText = `${LEFT}${" ".repeat(1_600)}Is it safe in pregnancy?`;
    const before = calls();
    expect(await say(2, "What about the Sample Reserve?")).toMatchObject(REFUSED);
    expect(calls()).toEqual(before);
  });

  it.each([
    ["the names", () => readNames.mockRejectedValueOnce(new ConversationStoreFault("down"))],
    ["the conversation", () => store.read.mockRejectedValueOnce(new ConversationStoreFault("down"))],
    ["a conversation that isn't there", () => store.read.mockResolvedValueOnce(null)],
  ])("asks nobody when %s can't be read, and leaves no mark", async (_what, breaks) => {
    breaks();
    expect(await say(1, LEFT)).toMatchObject({ result: { kind: "failed", reason: "model_unavailable" } });
    expect(calls()).toEqual([0, 0, 0]);
    expect(stored(1)).toMatchObject({ status: "failed" });
    expect(stored(1).accepted).toBeUndefined();
  });

  it("leaves no mark on an accepted question that got no answer, and lets nothing go on from one", async () => {
    const working = resolveAssistantMock.getMockImplementation()!;
    resolveAssistantMock.mockImplementationOnce((client) => {
      const built = working(client);
      return { ...built, model: { ...built.model, next: async () => { throw new Error("down"); } } };
    });
    expect(await say(1, LEFT)).toMatchObject({ result: { kind: "failed" } });
    expect(stored(1)).toMatchObject({ status: "failed" });
    expect(stored(1).accepted).toBeUndefined();
    stored(1).accepted = true;
    expect(await say(2, "What about the Sample Reserve?")).toMatchObject(REFUSED);
    expect(calls()).toEqual([0, 0, 0]);
  });
});
