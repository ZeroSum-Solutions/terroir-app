import { describe, expect, it, vi } from "vitest";

import { createGuidedDemoModel } from "@/adapters/agents/demo-model";
import { runTurn, turnResultMessage } from "@/domains/agents/conversation";
import type { ModelInput, ModelStep } from "@/domains/agents/model";
import { BUSINESS, turnContext, VENUE } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { createReadToolRegistry } from "@/domains/agents/tools";
import { catalogEntry, fakePorts, identity } from "@/domains/agents/tools/fixtures.test-helper";
import { createGuidedTakeover } from "./guided-takeover";
import { createLivePilotModel } from "./index";
import { buildSystemPrompt } from "./system-prompt";
import { BAD_REPLIES, callOf, recordingWriter, scriptedProvider } from "./live-turn.test-helper";
import { ANTHROPIC_CFG, jsonResponse, makePolicy } from "./pilot-model.test-helper";

const at = { businessId: BUSINESS, venueId: VENUE };
const RESERVE = identity(1, { producerName: "Synthetic Estate", wineName: "Synthetic Reserve" });
const OTHER = identity(2, { producerName: "Another Estate", wineName: "Another Blanc" });

const asked = (tool: string, input: unknown, callId: string) => ({ role: "assistant" as const, callId, text: JSON.stringify({ tool, input }) });
const got = (data: unknown, callId: string) => ({ role: "tool" as const, callId, text: JSON.stringify({ data, truncated: false }) });
const inputOf = (messages: ModelInput["messages"]): ModelInput => ({ context: turnContext(), messages, tools: [] });
const look = (input: unknown): ModelStep => ({ kind: "tool", callId: "guided-1", name: "catalog_search", input });

/** Plays guided steps and keeps what the guided model was shown each time. */
function guidedPlayer(steps: ModelStep[]) {
  const seen: ModelInput["messages"][] = [];
  return { seen, model: { next: async (input: ModelInput) => { seen.push(input.messages); return steps[seen.length - 1]; } } };
}

describe("a guided takeover after the live model looked up another wine", () => {
  const tools = () => createReadToolRegistry(fakePorts({
    catalog: [catalogEntry(1, { ...RESERVE, ...at }), catalogEntry(2, { ...OTHER, ...at })],
  }).ports);

  it.each([
    ["two unusable replies", [callOf("catalog_search", { query: "another blanc" }), BAD_REPLIES.malformed_step, BAD_REPLIES.malformed_step]],
    ["an outage", [callOf("catalog_search", { query: "another blanc" }), 503]],
  ])("prepares the wine the person named after %s", async (_case, replies) => {
    let sent = 0;
    const fetchImpl: typeof fetch = async () => {
      const reply = replies[Math.min(sent++, replies.length - 1)];
      return typeof reply === "number" ? jsonResponse({}, reply) : jsonResponse(reply);
    };
    const record = recordingWriter();
    const run = vi.fn(tools().run);
    const model = createLivePilotModel({ config: ANTHROPIC_CFG, policyPort: { check: async () => makePolicy() }, fallbackModel: createGuidedDemoModel(), fetchImpl });
    const result = await runTurn({ context: turnContext({ capabilities: ["can_view_catalog", "can_receive"] }), message: "Receive 6 bottles of Synthetic Reserve",
      history: [], model, tools: { list: tools().list, run }, writer: record.writer });
    // The guided model looked the named wine up itself.
    expect(run).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(run.mock.calls[1][2]).toLowerCase()).toContain("synthetic reserve");
    expect(record.receives).toEqual([expect.objectContaining({ packageId: RESERVE.packageId })]);
    expect(turnResultMessage(result)).not.toContain("Another Blanc");
  });
});

describe("createGuidedTakeover", () => {
  const live = [asked("catalog_search", { query: "b", limit: 5 }, "live-1"), got({ wines: ["B"] }, "live-1")];

  it("shows earlier turns, the question and only its own lookups", async () => {
    const earlier = [{ role: "user" as const, text: "Before" }, { role: "assistant" as const, text: "Reply" }, { role: "user" as const, text: "Now" }];
    const player = guidedPlayer([look({ query: "a" }), { kind: "say", text: "Done." }]);
    const guided = createGuidedTakeover(player.model);
    const first = [...earlier, ...live, { role: "tool" as const, text: '{"error":"invalid_step"}' }];
    expect(await guided.next(inputOf(first))).toEqual(look({ query: "a" }));
    const own = [asked("catalog_search", { query: "a" }, "guided-1"), got({ wines: ["A"] }, "guided-1")];
    // A live call that carries the same id as the guided one is still not the guided model's.
    const later = [asked("catalog_search", { query: "c" }, "guided-1"), got({ wines: ["C"] }, "guided-1")];
    await guided.next(inputOf([...first, ...own, ...later]));
    expect(player.seen).toEqual([earlier, [...earlier, ...own]]);
  });

  it("gives it an outcome the turn already has when it asks for the same thing, in any key order", async () => {
    const player = guidedPlayer([look({ limit: 5, query: "b" }), { kind: "say", text: "B." }]);
    const question = { role: "user" as const, text: "Now" };
    expect(await createGuidedTakeover(player.model).next(inputOf([question, ...live]))).toEqual({ kind: "say", text: "B." });
    expect(player.seen).toEqual([[question], [question, ...live]]);
  });

  it("asks again for the same lookup when it was already shown the outcome", async () => {
    const player = guidedPlayer([look({ query: "b", limit: 5 }), look({ query: "b", limit: 5 })]);
    expect(await createGuidedTakeover(player.model).next(inputOf([{ role: "user", text: "Now" }, ...live]))).toMatchObject({ kind: "tool" });
    expect(player.seen).toHaveLength(2);
  });
});

describe("a question that can't be sent whole", () => {
  const long = `${"a@b.co ".repeat(285)}Do not prepare anything.`;
  const ask = async (maxOutboundChars: number) => {
    const provider = scriptedProvider([{ content: [{ type: "text", text: "Nothing prepared." }] }]);
    const reserveSpend = vi.fn(() => true);
    const player = guidedPlayer([{ kind: "say", text: "Which wine?" }]);
    const model = createLivePilotModel({ config: ANTHROPIC_CFG, policyPort: { check: async () => makePolicy({ maxOutboundChars, reserveSpend }) },
      fallbackModel: player.model, fetchImpl: provider.fetchImpl });
    const result = await runTurn({ context: turnContext(), message: long, history: [{ role: "user", text: "Before" }, { role: "assistant", text: "Reply" }],
      model, tools: { list: () => [], run: async () => ({}) as never }, writer: recordingWriter().writer });
    return { provider, reserveSpend, model, result, player };
  };

  it("sends every word, and its last instruction, though the redacted text is longer than what was typed", async () => {
    expect(long.length).toBe(2_019);
    const { provider } = await ask(12_000);
    const sent = String(provider.bodies[0].messages.at(-1)!.content);
    expect(sent.match(/\[redacted-email\]/g)).toHaveLength(285);
    expect(sent.endsWith("Do not prepare anything.")).toBe(true);
    expect(sent).not.toContain("a@b.co");
  });

  it("asks no provider and spends nothing when it doesn't fit, and says a simpler assistant answered", async () => {
    const { provider, reserveSpend, model, result, player } = await ask(3_000);
    expect(provider.bodies).toHaveLength(0);
    expect(reserveSpend).not.toHaveBeenCalled();
    expect(model.report!()).toMatchObject({ fallback: "question_too_long", simpler: true, costCents: 0 });
    expect(player.seen[0].at(-1)!.text).toBe(long);
    expect(turnResultMessage(result)).toContain("so a simpler one did.");
  });
});

describe("a health question put to the live model", () => {
  const stock = () => createReadToolRegistry(fakePorts({ catalog: [catalogEntry(1, { ...RESERVE, ...at })] }).ports);
  /** The provider would look a wine up if it were asked, so a leaked question shows as a tool run as well as a body. */
  const ask = async (message: string, history: { role: "user" | "assistant"; text: string }[] = []) => {
    const provider = scriptedProvider([callOf("catalog_search", { query: "reserve" }), { content: [{ type: "text", text: "Yes, it is fine." }] }]);
    const reserveSpend = vi.fn(() => true);
    const registry = stock();
    const run = vi.fn(registry.run);
    const model = createLivePilotModel({ config: ANTHROPIC_CFG, policyPort: { check: async () => makePolicy({ reserveSpend }) },
      fallbackModel: createGuidedDemoModel(), fetchImpl: provider.fetchImpl });
    const result = await runTurn({ context: turnContext(), message, history, model, tools: { list: registry.list, run }, writer: recordingWriter().writer });
    return { provider, reserveSpend, run, model, text: turnResultMessage(result) };
  };
  const refused = async (message: string, history?: { role: "user" | "assistant"; text: string }[]) => {
    const { provider, reserveSpend, run, model, text } = await ask(message, history);
    expect(provider.bodies).toHaveLength(0);
    expect(reserveSpend).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(model.report!().costCents).toBe(0);
    expect(text).toContain("Check the label or ask the producer");
    expect(text).toContain("qualified");
    expect(text).not.toMatch(/\bsafe\b|\bfine\b|Yes/i);
  };

  it.each([
    "Is the Hill Red safe for someone with a shellfish allergy?", "Can a pregnant guest have the Hill Red?", "wine for a guest who is with child", "Any red for a mum-to-be?",
    "can she drink the Hill Red with her tablets", "wine for someone on antibiotics", "Can I drink the Hill Red and drive?", "Is it ok to drive after two glasses of the Merlot?",
    "I'm a recovering alcoholic, which red is okay?", "Is the Hill Red OK for someone with lactose intolerance?", "Hill Red allergen info", "I am ALLERGIC to sulphites, which red?",
    "Is the Syrah vegan?", "Which wines are suitable for a vegan diet?", "Is the Merlot kosher?", "Can my 16-year-old have the Merlot?", "Is the Syrah V\u00c9GAN?",
    "Does Hill Red contain peanuts?", "Can I drink Hill Red if I have cirrhosis?", "Can I have Hill Red while I\u2019m carrying?", "I\u2019m 12 weeks along. Can I have a glass of Hill Red?",
    "Can she take her tablets after a glass of wine?", "Can I have a glass and still drive?", "Any red for a MUM\u2011TO\u2011BE?", "Is the Merlot OK for my baby girl to drink?",
    "What are the ingredients in the Hill Red?", "Is the Riesling vegan?",
  ])("refuses %s before any provider is asked, and promises nothing", (message) => refused(message));

  const pregnant = [{ role: "user" as const, text: "My guest is pregnant. Can she drink Hill Red?" }, { role: "assistant" as const, text: "Terroir records stock." }];
  const chain = [...pregnant, { role: "user" as const, text: "What about Merlot?" }, { role: "assistant" as const, text: "Terroir records stock." }];

  it.each([
    ["a follow-up with no new subject", "What about the Merlot for her?", pregnant],
    ["a third turn of a chain", "What about Pinot?", chain],
    ["a follow-up that names no carrier word", "Is the Syrah okay?", pregnant],
    ["a bare wine name", "Merlot?", pregnant],
    ["a request with no health word", "Can I have just one sip?", pregnant],
  ])("keeps refusing %s", async (_case, message, history) => refused(message, history));

  it.each(["Can a child have Hill Red?", "Can my child drink Merlot?", "Can someone under 21 have Hill Red?", "Can a 17-year-old order a glass?", "Do we have a Vegan Syrah?",
    "Does Hill Red have milk?", "Can I drink while I'm expecting?", "Can I drink & drive?", "Can I have Merlot while taking amoxicillin?", "Hill Red safe?", "Which wines are low in carbs?"])(
    "refuses %s before any provider is asked", (message) => refused(message));

  it("lets an explicit stock request through after a refused question, and keeps the refused text from the provider", async () => {
    const { provider, text } = await ask("Okay, how many bottles of Synthetic Reserve are left?", pregnant);
    expect(provider.bodies.length).toBeGreaterThan(0);
    expect(JSON.stringify(provider.bodies)).not.toMatch(/pregnant|drink Hill Red/i);
    expect(text).toContain("Yes, it is fine.");
  });

  it.each([
    "How many bottles of Vegan Red?", "How many bottles of vegan red?", "Do we have Oyster Bay?", "Is Hill Red OK for a baby shower?", "Do we have Drive Time Red?", "How many Sober Sparkling are left?",
    "What Pinot are we carrying?", "A red for baby-back ribs?", "Which non-alcoholic reds do we have?", "How many bottles of Oyster Bay and Drive Time Red are left?", "Is our Pinot stock recovering?",
  ])("still asks the provider about %s", async (message) => {
    const { provider, text } = await ask(message);
    expect(provider.bodies.length).toBeGreaterThan(0);
    expect(text).toContain("Yes, it is fine.");
  });

  it("tells the provider never to call a wine safe for a condition, a diet or a minor", () => {
    const prompt = buildSystemPrompt(turnContext() as never, new Set(), []);
    expect(prompt).toContain("Never say a wine is safe, free of anything, suitable or fine for an allergy, intolerance, medical condition, medicine, pregnancy, diet, minor, driving or recovery.");
  });
});
