import { describe, expect, it } from "vitest";

import { createGuidedDemoModel, GUIDED_DEMO_HELP_TEXT } from "@/adapters/agents/demo-model";
import { runTurn } from "@/domains/agents/conversation";
import type { TurnModel } from "@/domains/agents/conversation/ports";
import { SAY_REPLACED_TEXT } from "@/domains/agents/conversation/say-check";
import { fakeTools, memoryProposals, turnContext } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { createLivePilotModel } from "./index";
import { sayOf, scriptedProvider } from "./live-turn.test-helper";
import { ANTHROPIC_CFG, makeFallback, makeModelInput, makePolicy, OPENAI_CFG } from "./pilot-model.test-helper";
import { PROVIDER_CUT_OFF_TEXT, PROVIDER_EMPTY_TEXT, PROVIDER_REFUSED_TEXT } from "./transports";

const live = (config: typeof ANTHROPIC_CFG, reply: unknown) => {
  const provider = scriptedProvider([reply]);
  const model = createLivePilotModel({ config, policyPort: { check: async () => makePolicy({ provider: config.provider, model: config.model }) },
    fallbackModel: makeFallback().model, fetchImpl: provider.fetchImpl });
  return { model, provider };
};
const choice = (finish_reason: string | undefined, message?: unknown) => ({ choices: [{ ...(finish_reason ? { finish_reason } : {}), ...(message === undefined ? {} : { message }) }] });

describe("the words of the guided assistant are not checked as a provider's", () => {
  it("keeps the guided help text, which names an example count and receive", async () => {
    const guided = createGuidedDemoModel();
    const model: TurnModel = Object.assign(guided, { report: () => ({ mode: "guided" as const, model: null, fallback: null, simpler: false, costCents: 0 }) });
    const result = await runTurn({ context: turnContext({ capabilities: ["can_view_catalog", "can_count", "can_receive"] }), message: "help", history: [], model,
      tools: fakeTools(), writer: memoryProposals().writer });
    expect(result).toMatchObject({ kind: "answer" });
    expect(result).not.toMatchObject({ text: SAY_REPLACED_TEXT });
    expect(result).not.toHaveProperty("replaced");
    expect(GUIDED_DEMO_HELP_TEXT).toContain("6 bottles");
  });

  it("keeps the guided help text when the live model stands in with it, and still checks the provider's own words", async () => {
    const ask = (model: TurnModel) => runTurn({ context: turnContext({ capabilities: ["can_view_catalog", "can_count", "can_receive"] }), message: "help", history: [], model,
      tools: fakeTools(), writer: memoryProposals().writer });
    const unconfigured = createLivePilotModel({ config: null, policyPort: { check: async () => makePolicy() }, fallbackModel: createGuidedDemoModel() });
    expect(await ask(unconfigured)).not.toHaveProperty("replaced");
    expect(await ask(live(ANTHROPIC_CFG, sayOf("We have 6 bottles of Reserve.")).model)).toMatchObject({ replaced: "figure" });
  });
});

describe("a provider that ends without an answer", () => {
  const step = async (config: typeof ANTHROPIC_CFG, reply: unknown) => {
    const { model } = live(config, reply);
    const said = await model.next(makeModelInput());
    return { said, report: model.report?.() };
  };

  it.each([
    ["Anthropic refusal with no content", ANTHROPIC_CFG, { stop_reason: "refusal" }, PROVIDER_REFUSED_TEXT],
    ["Anthropic cut off with no content", ANTHROPIC_CFG, { stop_reason: "max_tokens" }, PROVIDER_CUT_OFF_TEXT],
    ["Anthropic empty text", ANTHROPIC_CFG, { content: [{ type: "text", text: "  " }] }, PROVIDER_EMPTY_TEXT],
    ["OpenAI content filter with no message", OPENAI_CFG, choice("content_filter"), PROVIDER_REFUSED_TEXT],
    ["OpenAI refusal field", OPENAI_CFG, choice("stop", { refusal: "I can't help with that." }), PROVIDER_REFUSED_TEXT],
    ["OpenAI length", OPENAI_CFG, choice("length", { content: "The stock is" }), PROVIDER_CUT_OFF_TEXT],
    ["OpenAI empty content", OPENAI_CFG, choice("stop", { content: "" }), PROVIDER_EMPTY_TEXT],
    ["OpenAI empty parts", OPENAI_CFG, choice("stop", { content: [] }), PROVIDER_EMPTY_TEXT],
  ])("answers %s with one plain sentence that is not a claim about the records", async (_name, config, reply, text) => {
    const { said, report } = await step(config, reply);
    expect(said).toEqual({ kind: "say", text });
    expect(report).toMatchObject({ words: "notice", cutCallIds: [] });
  });

  it("joins the text parts of an OpenAI content array", async () => {
    const { said, report } = await step(OPENAI_CFG, choice("stop", { content: [{ type: "text", text: "Rack A is" }, { type: "text", text: "clear." }] }));
    expect(said).toEqual({ kind: "say", text: "Rack A is\nclear." });
    expect(report).toMatchObject({ words: "provider" });
  });

  it("treats a content that is neither text nor parts as a malformed reply, which the turn tries again", async () => {
    for (const reply of [choice("stop", { content: { text: "x" } }), choice("stop", { content: [{ type: "text" }] }), { content: [{ type: "text", text: 5 }] }]) {
      const config = "choices" in reply ? OPENAI_CFG : ANTHROPIC_CFG;
      await expect(step(config, reply)).rejects.toMatchObject({ code: "malformed_step" });
    }
  });

  it("does not show the cut-off sentence as grounded after a read", async () => {
    const provider = scriptedProvider([{ content: [{ type: "tool_use", id: "toolu_a", name: "catalog.find", input: {} }] }, { stop_reason: "max_tokens", content: [] }]);
    const model = createLivePilotModel({ config: ANTHROPIC_CFG, policyPort: { check: async () => makePolicy() }, fallbackModel: makeFallback().model, fetchImpl: provider.fetchImpl });
    const result = await runTurn({ context: turnContext(), message: "How much?", history: [], model, tools: fakeTools(), writer: memoryProposals().writer });
    expect(result).toMatchObject({ kind: "answer", text: PROVIDER_CUT_OFF_TEXT, grounded: false });
    expect(result).not.toHaveProperty("replaced");
  });
});

