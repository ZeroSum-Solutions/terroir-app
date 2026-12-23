import { WINE_FACTS_NOTICE } from "@/domains/agents/conversation/read-labels";
import { describe, expect, it } from "vitest";
import type { ModelInput } from "@/domains/agents/model";
import { historyFromTurns, turnCompletion, turnResultMessage } from "@/domains/agents/conversation";
import { wine } from "@/domains/wine-knowledge/wines.test-helper";
import { guidedConversation } from "@/adapters/agents/demo-model/demo-conversation.test-helper";
import { toolsWith } from "@/adapters/agents/demo-model/wine-finder/wine-tools.test-helper";
import { buildRedactedOutboundPayload, DEFAULT_ALLOWED_DATA_CLASSES } from "./index";
import { makeTestContext, TEST_IDS as IDS } from "./pilot-model.test-helper";

const FACT_ID = "00000000-0000-4000-8000-00000000fac7";
const source = { assertionId: FACT_ID, sourceKind: "owner_tasting", observedAt: "2026-11-01T00:00:00.000Z", sourceRef: "SENTINEL-REF" };
const data = {
  mustSay: "Check the label or ask the producer.",
  asOf: "2026-12-01T10:00:00.000Z", winesInStock: 1, winesWithFacts: 1, matched: 1, notAnswered: null, labelOnly: 0, notConfirmed: 0, againstGuide: 0, matchedNotOpen: 3, understood: ["for lamb"], notUsed: [], unclear: [], didYouMean: [], missing: [],
  guide: { label: "Terroir pairing guide", version: 1 }, leftOut: [{ reason: "facts_not_recorded", count: 1, examples: ["Maker · Other"] }], extra: "SENTINEL-EXTRA",
  wines: [{ packageId: IDS.packageId, wine: "Maker · Hill", sealedPackages: 2, openBottles: 0, foundBy: "recorded_facts", matchedOnLabel: [], unknown: ["body"], grapesUnclear: false,
    reasons: [{ basis: "pairing_guide", text: "Red suits lamb.", sources: [source] }], cautions: [], conflicts: [{ field: "style", text: "Sources disagree on style.", sources: [source] }] }],
};
const spec = (name: string) => ({ name, description: `Does ${name}`, inputJsonSchema: { type: "object", properties: {} } });
const input: ModelInput = {
  context: makeTestContext(), tools: [spec("stock_on_hand"), spec("find_wines")],
  messages: [
    { role: "user", text: "What goes with lamb?" },
    { role: "assistant", callId: "c1", text: JSON.stringify({ tool: "find_wines", input: { query: "lamb" } }) },
    { role: "tool", callId: "c1", text: JSON.stringify({ data, truncated: false, evidence: [{ kind: "wine_fact", id: FACT_ID, label: "SENTINEL-LABEL", observedAt: source.observedAt }] }) },
  ],
};

describe("recorded wine facts and a live model", () => {
  it("are not in the default list, which holds these five classes", () => {
    expect(DEFAULT_ALLOWED_DATA_CLASSES).toHaveLength(5);
    expect(DEFAULT_ALLOWED_DATA_CLASSES).not.toContain("wine_facts");
  });

  it("stay here by default: the tool is not offered and its result is not sent", () => {
    const payload = buildRedactedOutboundPayload(input, { allowedDataClasses: DEFAULT_ALLOWED_DATA_CLASSES, maxOutboundChars: 12_000 });
    expect(payload.tools.map((tool) => tool.name)).toEqual(["stock_on_hand"]);
    const sent = JSON.stringify(payload.messages);
    for (const kept of ["Red suits", "Maker", "SENTINEL", FACT_ID]) expect(sent).not.toContain(kept);
  });

  it("send only values, source kind and date once the class is allowed", () => {
    const payload = buildRedactedOutboundPayload(input, { allowedDataClasses: [...DEFAULT_ALLOWED_DATA_CLASSES, "wine_facts"], maxOutboundChars: 12_000 });
    expect(payload.tools.map((tool) => tool.name)).toContain("find_wines");
    const sent = JSON.stringify({ systemPrompt: payload.systemPrompt, messages: payload.messages, tools: payload.tools });
    for (const shown of ["Check the label or ask the producer.", "Red suits lamb.", "owner_tasting", "2026-11-01", "Terroir pairing guide", "Sources disagree on style.", '\\"labelOnly\\":0', '\\"notConfirmed\\":0', '\\"matchedNotOpen\\":3']) expect(sent).toContain(shown);
    for (const kept of ["SENTINEL", FACT_ID, IDS.packageId]) expect(sent).not.toContain(kept);
  });

  it("stay here after a guided answer said them, until the class is allowed", async () => {
    const hill = wine(1, { wineName: "Hill Red" }, { style: "red", body: "full" });
    // Long enough that the end of the reply, where the marker is, is cut from history.
    const cellar = [hill, ...Array.from({ length: 12 }, (_, i) => wine(i + 2, { wineName: `Long ${"name ".repeat(20)}${i}` }, { style: "red", body: "full" }))];
    const { result } = await guidedConversation({}).say("What goes with lamb?", { tools: toolsWith(cellar) });
    const stored = { turn: 1, personText: "What goes with lamb?", ...turnCompletion(result, turnResultMessage(result)) };
    expect(stored.replyText!.length).toBeGreaterThan(1500);
    const next: ModelInput = { ...input, messages: [...historyFromTurns([stored], 2), { role: "user", text: "And how many are left?" }] };
    const sent = (extra: "wine_facts"[]) => JSON.stringify(buildRedactedOutboundPayload(next, { allowedDataClasses: [...DEFAULT_ALLOWED_DATA_CLASSES, ...extra], maxOutboundChars: 12_000 }).messages);
    expect(sent([])).toContain("And how many are left?");
    for (const kept of ["Hill Red", "suits lamb", "team tasting"]) expect(sent([])).not.toContain(kept);
    expect(sent(["wine_facts"])).toContain("suits lamb");
  });

  it("stay here when a later answer repeats them in any words, and earlier answers still go", async () => {
    const hill = wine(1, { wineName: "Hill Syrah" }, { style: "red", body: "full" });
    const { result } = await guidedConversation({}).say("What goes with lamb?", { tools: toolsWith([hill]) });
    const saidAt = (turn: number, text: string) => ({ turn, personText: `Question ${turn}`, ...turnCompletion({ kind: "answer", text, evidence: [], toolCalls: [] } as never, text) });
    const turns = [
      saidAt(1, "There are 6 sealed bottles in the cellar."),
      { turn: 2, personText: "What goes with lamb?", ...turnCompletion(result, turnResultMessage(result)) },
      saidAt(3, "Hill Syrah, full body, from a team tasting."), saidAt(4, "Hill Syrah is the big one."),
    ];
    const next: ModelInput = { ...input, messages: [...historyFromTurns(turns, 5), { role: "user", text: "Thanks. And now?" }] };
    const sent = (extra: "wine_facts"[]) => JSON.stringify(buildRedactedOutboundPayload(next, { allowedDataClasses: [...DEFAULT_ALLOWED_DATA_CLASSES, ...extra], maxOutboundChars: 12_000 }).messages);
    expect(sent([])).not.toContain("full body");
    expect(sent([])).not.toContain("the big one");
    expect(sent([])).toContain("6 sealed bottles in the cellar");
    expect(sent(["wine_facts"])).toContain("Hill Syrah, full body");
  });

  it("hold back no other lookup made after them", () => {
    const messages: ModelInput["messages"] = [
      { role: "user", text: "What goes with lamb?" }, { role: "assistant", text: `Hill Syrah.\n\n${WINE_FACTS_NOTICE}` }, { role: "user", text: "How many are there?" },
      { role: "assistant", text: JSON.stringify({ tool: "stock_on_hand", input: {} }), callId: "c1" }, { role: "tool", text: JSON.stringify({ data: { groups: [] }, truncated: false }), callId: "c1" },
    ];
    const sent = buildRedactedOutboundPayload({ ...input, messages }, { allowedDataClasses: DEFAULT_ALLOWED_DATA_CLASSES, maxOutboundChars: 12_000 }).messages;
    expect(JSON.stringify(sent)).not.toContain("Hill Syrah");
    expect(sent.filter((message) => message.callId === "c1").map((message) => message.role)).toEqual(["assistant", "tool"]);
    expect(JSON.stringify(sent.at(-2))).toContain("stock_on_hand");
  });
});
