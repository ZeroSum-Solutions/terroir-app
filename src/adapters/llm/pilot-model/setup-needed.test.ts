import { describe, expect, it } from "vitest";

import type { ModelInput } from "@/domains/agents/model";
import { buildRedactedOutboundPayload, DEFAULT_ALLOWED_DATA_CLASSES } from "./index";
import { makeTestContext, TEST_IDS as IDS } from "./pilot-model.test-helper";

const LOT = `stock_lot:${IDS.lotId}@${IDS.locationId}`;
const send = (setupNeeded?: string[]) => {
  const group = { coverage: "complete", packageId: IDS.packageId, wineId: IDS.wineId, wine: "Alpha · Nebbiolo", locationId: IDS.locationId, place: "Bar", sealedPackages: 6, openBottles: 0, openRemainingMl: 0, evidenceIds: [LOT], ...(setupNeeded ? { setupNeeded } : {}) };
  const input: ModelInput = { context: makeTestContext(), tools: [{ name: "stock_on_hand", description: "Reads stock", inputJsonSchema: { type: "object", properties: {} } }], messages: [
    { role: "user", text: "I counted 4 bottles of Nebbiolo" },
    { role: "assistant", callId: "c1", text: JSON.stringify({ tool: "stock_on_hand", input: {} }) },
    { role: "tool", callId: "c1", text: JSON.stringify({ data: { asOf: "2026-12-01T10:00:00.000Z", coverageScope: "active_places", groups: [group] }, truncated: false }) },
  ] };
  const payload = buildRedactedOutboundPayload(input, { allowedDataClasses: DEFAULT_ALLOWED_DATA_CLASSES, maxOutboundChars: 12_000 });
  return { payload, group: JSON.parse(payload.messages.at(-1)!.text).data.groups[0] };
};

describe("stock that was received and not set up", () => {
  it("reaches a live model by the same reference as its evidence, never by its id", () => {
    const { payload, group } = send([LOT]);
    expect(group.setupNeeded).toEqual(group.evidenceIds);
    expect(group.setupNeeded[0]).toMatch(/^stock_lot:ref_\d+@ref_\d+$/);
    expect(JSON.stringify(payload.messages)).not.toContain(IDS.lotId);
    expect(payload.systemPrompt).toContain("setupNeeded was received and not set up");
  });
  it("is left out when everything is set up", () => {
    expect(send().group).not.toHaveProperty("setupNeeded");
  });
});
