import { describe, expect, it, vi } from "vitest";

import { createGuidedDemoModel } from "@/adapters/agents/demo-model";
import { readVenueNames } from "@/adapters/agents/tools/venue-names";
import { historyFromTurns, runTurn, turnCompletion, turnResultMessage } from "@/domains/agents/conversation";
import type { TurnHistoryMessage } from "@/domains/agents/conversation/ports";
import { BUSINESS, turnContext, VENUE } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { QUESTION_REFUSED_TEXT } from "@/domains/agents/question-gate";
import { createReadToolRegistry } from "@/domains/agents/tools";
import { catalogEntry, fakePorts, identity, lot } from "@/domains/agents/tools/fixtures.test-helper";
import type { TenantProviderPolicy } from "./index";
import { createLivePilotModel } from "./index";
import { callOf, recordingWriter, sayOf, scriptedProvider } from "./live-turn.test-helper";
import { ANTHROPIC_CFG, makePolicy } from "./pilot-model.test-helper";

const at = { businessId: BUSINESS, venueId: VENUE };
const RESERVE = identity(1, { producerName: "Synthetic Estate", wineName: "Synthetic Reserve" });
const VEGAN = identity(2, { producerName: "Synthetic Farm", wineName: "Vegan Red" });
const ELSEWHERE = identity(3, { producerName: "Another Place", wineName: "Purple Zebra" });

/** A provider that would look a wine up and then vouch for it, so a question that leaks shows in every spy. */
async function ask(message: string, options: { history?: TurnHistoryMessage[]; unansweredBefore?: boolean; policy?: Partial<TenantProviderPolicy>; capabilities?: string[]; fail?: "stock" | "catalog" | "places" } = {}) {
  const provider = scriptedProvider([callOf("stock_on_hand", {}), sayOf("There are 4.")]);
  const reserveSpend = vi.fn(() => true);
  const { ports } = fakePorts({ stock: { lots: [lot(1, 1, 4, RESERVE, at)] }, catalog: [catalogEntry(2, { ...VEGAN, ...at }), catalogEntry(3, ELSEWHERE)]});
  const down = async () => { throw new Error("down"); };
  if (options.fail === "stock") ports.stock.readStock = down;
  if (options.fail === "catalog") ports.catalog.listApproved = down;
  const registry = createReadToolRegistry(ports);
  const run = vi.fn(registry.run);
  const guided = createGuidedDemoModel(), asked = vi.fn(guided.next);
  const model = createLivePilotModel({ config: ANTHROPIC_CFG, policyPort: { check: async () => makePolicy({ reserveSpend, ...options.policy }) }, fallbackModel: { ...guided, next: asked },
    fetchImpl: provider.fetchImpl, readNames: (context, said) => readVenueNames(ports, context, said, options.fail === "places" ? down : async () => ["Rack 1", "Rack 9"]) });
  const result = await runTurn({ context: turnContext({ capabilities: options.capabilities ?? ["can_view_catalog"] }), message, history: options.history ?? [], unansweredBefore: options.unansweredBefore,
    model, tools: { list: registry.list, run }, writer: recordingWriter().writer });
  return { result, provider, reserveSpend, run, asked, model };
}
async function expectRefused(turn: ReturnType<typeof ask>) {
  const { result, provider, reserveSpend, run, asked, model } = await turn;
  expect(result).toEqual({ kind: "refused", reason: "question_not_taken" });
  expect(turnResultMessage(result)).toBe(QUESTION_REFUSED_TEXT);
  expect(provider.bodies).toHaveLength(0);
  for (const spy of [reserveSpend, run, asked]) expect(spy).not.toHaveBeenCalled();
  expect(model.report!()).toMatchObject({ costCents: 0, fallback: null, simpler: false });
}
const PREGNANT: TurnHistoryMessage[] = [{ role: "user", text: "My guest is pregnant. Can she drink Synthetic Reserve?" }, { role: "assistant", text: QUESTION_REFUSED_TEXT }];

describe("the live model's question gate", () => {
  it.each(["Does Synthetic Reserve have milk?", "Is Synthetic Reserve ok for a coeliac?", "How many bottles of Synthetic Reserve can my son have?", "What goes with lamb?"])(
    "refuses %s before a provider, a lookup or any spend", (message) => expectRefused(ask(message)));

  it("refuses the same with no budget left, so the guided assistant isn't asked it either", () => expectRefused(ask("Is it kosher?", { policy: { budgetRemainingCents: 0 } })));
  it("refuses a name from another venue, or one this person may not look up", async () => {
    await expectRefused(ask("How many bottles of Purple Zebra are left?"));
    await expectRefused(ask("How many bottles of Synthetic Reserve are left?", { capabilities: [] }));
  });

  it("is stored as a refusal, in the words the next turns are held to", async () => {
    const { result } = await ask("Is Synthetic Reserve vegan?");
    expect(turnCompletion(result, turnResultMessage(result))).toEqual({ status: "answered", replyText: QUESTION_REFUSED_TEXT, resultKind: "refused", proposalId: null });
  });

  it("knows a wine in a catalog too long to list, and a place with nothing in it", async () => {
    const { ports } = fakePorts({ stock: { lots: [lot(1, 1, 4, RESERVE, at)] } });
    ports.catalog.listApproved = async () => { throw new Error("too many"); };
    ports.catalog.searchCandidates = vi.fn(async () => ({ rows: [catalogEntry(2, { ...VEGAN, ...at })], approvedPackages: 9_000 }));
    const names = await readVenueNames(ports, turnContext({ capabilities: ["can_view_catalog"] }), "Move 2 Vegan Red to Rack 9", async () => ["Rack 9"]);
    expect(names).toEqual({ wines: [{ producer: "Synthetic Estate", name: "Synthetic Reserve" }, { producer: "Synthetic Farm", name: "Vegan Red" }], places: ["Rack 9"] });
    expect((await ask("Move 2 Vegan Red to Rack 9")).result).toMatchObject({ kind: "answer", accepted: true });
  });

  it("marks what it took, and goes on only from a marked turn with nothing unanswered in between", async () => {
    const { result } = await ask("How many bottles of Synthetic Reserve are left?");
    expect(result).toMatchObject({ kind: "answer", accepted: true });
    const reply = turnCompletion(result, turnResultMessage(result)).replyText!;
    const stored = { turn: 1, status: "answered" as const, personText: "How many bottles of Synthetic Reserve are left?", replyText: reply, resultKind: "answer" as const, proposalId: null };
    const history = historyFromTurns([stored], 2);
    expect(history).toEqual([{ role: "user", text: stored.personText, accepted: true }, { role: "assistant", text: "There are 4." }]);
    expect((await ask("And the Vegan Red?", { history })).result).toMatchObject({ kind: "answer", accepted: true });
    await expectRefused(ask("And the Vegan Red?", { history, unansweredBefore: true }));
    await expectRefused(ask("And the Vegan Red?", { history: [...history, ...PREGNANT] }));
    // A guided answer, or one from before this mark existed, counts as refused.
    await expectRefused(ask("And the Vegan Red?", { history: historyFromTurns([{ ...stored, replyText: "There are 4." }], 2) }));
    // A question longer than history keeps was never read whole, so its mark is dropped.
    expect(historyFromTurns([{ ...stored, personText: "x".repeat(1_501) }], 2)[0]).not.toHaveProperty("accepted");
  });

  it("shows the provider nothing from a turn without the mark", async () => {
    const { provider } = await ask("What’s in stock?", { history: [{ role: "user", text: "Which bottles are open?" }, { role: "assistant", text: "Hill Red is fine for her." }] });
    expect(provider.bodies[0].messages).toEqual([{ role: "user", content: "What’s in stock?" }]);
  });

  it.each(["How many bottles of Synthetic Reserve are left?", "How many bottles of Vegan Red are left?"])("asks the provider %s, once refused text is taken out", async (message) => {
    const { result, provider } = await ask(message, { history: PREGNANT });
    expect(result).toMatchObject({ kind: "answer", text: "There are 4.", grounded: true });
    expect(provider.bodies).toHaveLength(2);
    for (const body of provider.bodies) {
      expect(body.messages[0]).toEqual({ role: "user", content: message });
      expect(JSON.stringify(body.messages)).not.toMatch(/pregnant|whole question/);
    }
  });

  it.each(["stock", "catalog", "places"] as const)("asks no provider when the %s names can't be read", async (fail) => {
    const { result, provider, reserveSpend } = await ask("How many bottles of Synthetic Reserve are left?", { fail });
    expect(result).toEqual({ kind: "failed", reason: "model_unavailable" });
    expect([provider.bodies.length, reserveSpend.mock.calls.length]).toEqual([0, 0]);
  });
});
