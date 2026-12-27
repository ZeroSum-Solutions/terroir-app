import { describe, expect, it, vi } from "vitest";

import { createGuidedDemoModel } from "@/adapters/agents/demo-model";
import { toolsWith } from "@/adapters/agents/demo-model/wine-finder/wine-tools.test-helper";
import { runTurn, turnResultMessage } from "@/domains/agents/conversation";
import { TurnTimedOut, type TurnTools } from "@/domains/agents/conversation/ports";
import { ACCEPTED_NOTICE, READ_NOTICES, SIMPLER_NOTICE, WINE_FACTS_NOTICE, stripReadLabels } from "@/domains/agents/conversation/read-labels";
import { turnContext } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { wine } from "@/domains/wine-knowledge/wines.test-helper";
import { createLivePilotModel, DEFAULT_ALLOWED_DATA_CLASSES } from "./index";
import { BAD_REPLIES, callOf, recordingWriter, sayOf, scriptedProvider, type WireBody } from "./live-turn.test-helper";
import { ANTHROPIC_CFG, makePolicy } from "./pilot-model.test-helper";

/** A live turn that uses find_wines, over the real ranking and a scripted provider. */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const red = (n: number) => wine(n, { producerName: "Alpha", wineName: `Hill Syrah ${n}`, openBottles: 1 }, { style: "red", body: "full", sweetness: "dry", grapes: ["Syrah"] });
const cellar = (count: number) => Array.from({ length: count }, (_, i) => red(i + 1));
const LAMB = callOf("find_wines", { query: "What goes with lamb?", openOnly: true });

function ask(replies: readonly unknown[], options: { wines?: number; allowed?: boolean; limit?: number; tools?: TurnTools; message?: string; signal?: AbortSignal; history?: { role: "user" | "assistant"; text: string }[] } = {}) {
  const provider = scriptedProvider(replies);
  const tools = options.tools ?? toolsWith(cellar(options.wines ?? 2));
  const allowedDataClasses = options.allowed === false ? DEFAULT_ALLOWED_DATA_CLASSES : [...DEFAULT_ALLOWED_DATA_CLASSES, "wine_facts" as const];
  const model = createLivePilotModel({ config: ANTHROPIC_CFG, policyPort: { check: async () => makePolicy({ maxOutboundChars: options.limit ?? 12_000, allowedDataClasses }) },
    fallbackModel: createGuidedDemoModel(), fetchImpl: provider.fetchImpl });
  const result = runTurn({ context: turnContext({ capabilities: ["can_view_catalog"] }), message: options.message ?? "What’s in stock?", history: options.history ?? [], model, tools,
    writer: recordingWriter().writer, signal: options.signal });
  return { result, bodies: provider.bodies };
}
const offered = (body: WireBody) => (body.tools ?? []).map((tool) => tool.name);
const resultIn = (body: WireBody) => {
  const block = body.messages.flatMap((message) => (Array.isArray(message.content) ? message.content : [])).findLast((entry) => entry.type === "tool_result");
  return JSON.parse(String(block?.content)) as { truncated?: boolean; data: { matched: number; wines: { packageId: string }[] } };
};

describe("find_wines in a live turn", () => {
  it("is offered with its whole description, sends tokens for ids and keeps what the model asked", async () => {
    const turn = ask([LAMB, sayOf("Hill Syrah 1.")]);
    const message = turnResultMessage(await turn.result);
    const tool = turn.bodies[0].tools!.find((entry) => entry.name === "find_wines")!;
    expect(tool.description).toMatch(/the person's exact words\.$/);
    expect(JSON.stringify(turn.bodies)).not.toMatch(UUID);
    expect(resultIn(turn.bodies[1]).data.wines.map((row) => row.packageId)).toEqual(["ref_1", "ref_2"]);
    expect(JSON.stringify(turn.bodies[1].messages)).toContain('"openOnly":true');
    expect(message).toBe(`Hill Syrah 1.\n\n${WINE_FACTS_NOTICE} ${ACCEPTED_NOTICE}`);
  });

  it("is cut by whole wines at the outbound limit, and the person is told", async () => {
    const whole = ask([LAMB, sayOf("Hill Syrah 1.")], { wines: 8, limit: 60_000 }), cut = ask([LAMB, sayOf("Hill Syrah 1.")], { wines: 8, limit: 3_000 });
    expect(turnResultMessage(await whole.result)).not.toContain(READ_NOTICES.cut);
    const message = turnResultMessage(await cut.result);
    const all = resultIn(whole.bodies[1]), some = resultIn(cut.bodies[1]);
    expect(some.truncated).toBe(true);
    expect(some.data.wines.length).toBeGreaterThan(0);
    expect(some.data.wines.length).toBeLessThan(all.data.wines.length);
    expect(some.data.wines).toEqual(all.data.wines.slice(0, some.data.wines.length));
    expect(message).toBe(`Hill Syrah 1.\n\n${READ_NOTICES.cut} ${WINE_FACTS_NOTICE} ${ACCEPTED_NOTICE}`);
    expect(stripReadLabels(message)).toBe("Hill Syrah 1.");
  });

  it("is not offered without the wine-facts class, and a call to it anyway reads nothing", async () => {
    const tools = toolsWith(cellar(1)), run = vi.fn(tools.run);
    const turn = ask([LAMB, sayOf("I can't look that up.")], { allowed: false, tools: { list: tools.list, run } });
    await turn.result;
    expect(offered(turn.bodies[0])).not.toContain("find_wines");
    expect(run).not.toHaveBeenCalled();
  });

  it("keeps an earlier wine answer back, and still marks the reply after it", async () => {
    const history = [{ role: "user" as const, text: "What goes with lamb?" }, { role: "assistant" as const, text: `Hill Syrah, full body.\n\n${WINE_FACTS_NOTICE}` }];
    const turn = ask([sayOf("Hello.")], { allowed: false, history, message: "What’s in stock?" });
    const message = turnResultMessage(await turn.result);
    expect(JSON.stringify(turn.bodies)).not.toContain("full body");
    expect(message).toBe(`Hello.\n\n${READ_NOTICES.no_read} ${WINE_FACTS_NOTICE} ${ACCEPTED_NOTICE}`);
  });

  it("is asked again by the guided assistant when it stands in, and both sentences are said", async () => {
    const turn = ask([callOf("find_wines", { query: "What goes with oysters?" }), BAD_REPLIES.malformed_step, BAD_REPLIES.malformed_step]);
    const message = turnResultMessage(await turn.result);
    expect(message).toContain("There’s no stock on record here.");
    expect(message.endsWith(`${WINE_FACTS_NOTICE} ${SIMPLER_NOTICE} ${ACCEPTED_NOTICE}`)).toBe(true);
    expect(stripReadLabels(message)).not.toContain(WINE_FACTS_NOTICE);
  });

  it("does not hold a turn past its time limit", async () => {
    const stop = new AbortController(), tools = toolsWith(cellar(1));
    const turn = ask([LAMB], { signal: stop.signal, tools: { list: tools.list, run: () => { queueMicrotask(() => stop.abort(new TurnTimedOut())); return new Promise(() => {}); } } });
    expect(await turn.result).toEqual({ kind: "failed", reason: "timed_out" });
  });
});
