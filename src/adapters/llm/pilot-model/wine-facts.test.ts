import { describe, expect, it } from "vitest";
import type { ModelInput } from "@/domains/agents/model";
import { buildRedactedOutboundPayload, DEFAULT_ALLOWED_DATA_CLASSES } from "./index";
import { makeTestContext, TEST_IDS as IDS } from "./pilot-model.test-helper";

const FACT_ID = "00000000-0000-4000-8000-00000000fac7";
const source = { assertionId: FACT_ID, sourceKind: "owner_tasting", observedAt: "2026-11-01T00:00:00.000Z", sourceRef: "SENTINEL-REF" };
const data = {
  asOf: "2026-12-01T10:00:00.000Z", winesInStock: 1, winesWithFacts: 1, matched: 1, understood: ["for lamb"], notUsed: [], unclear: [], didYouMean: [], missing: [],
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
    for (const shown of ["Red suits lamb.", "owner_tasting", "2026-11-01", "Terroir pairing guide", "Sources disagree on style."]) expect(sent).toContain(shown);
    for (const kept of ["SENTINEL", FACT_ID, IDS.packageId]) expect(sent).not.toContain(kept);
  });
});
