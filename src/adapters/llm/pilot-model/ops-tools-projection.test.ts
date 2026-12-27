import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { ModelInput } from "@/domains/agents/model";
import { createReadTools } from "@/domains/agents/tools";
import { opsPorts } from "@/domains/agents/tools/ops-fakes.test-helper";
import { buildRedactedOutboundPayload, DEFAULT_ALLOWED_DATA_CLASSES, resolveTurnRefs } from "./index";
import { makeTestContext, TEST_IDS as IDS } from "./pilot-model.test-helper";

const OPS = ["losses_summary", "open_bottle_age", "venue_overview", "venue_places", "venue_settings"];
const policy = { allowedDataClasses: DEFAULT_ALLOWED_DATA_CLASSES, maxOutboundChars: 12_000 };
const toolPair = (callId: string, tool: string, data: Record<string, unknown>) => [
  { role: "assistant" as const, callId, text: JSON.stringify({ tool, input: {} }) },
  { role: "tool" as const, callId, text: JSON.stringify({ data, truncated: false }) },
];

describe("the ops read tools for a live model", () => {
  it("offers all five, with the real tools' schemas, when stock data is allowed", () => {
    const tools = createReadTools(opsPorts().ports).filter((tool) => OPS.includes(tool.name))
      .map((tool) => ({ name: tool.name, description: tool.description, inputJsonSchema: z.toJSONSchema(tool.inputSchema) as Record<string, unknown> }));
    expect(tools.map((tool) => tool.name).sort()).toEqual([...OPS].sort());
    const payload = buildRedactedOutboundPayload({ context: makeTestContext(), messages: [{ role: "user", text: "How are we doing?" }], tools }, policy);
    expect(payload.tools.map((tool) => tool.name).sort()).toEqual([...OPS].sort());
    // Sent whole: a cut description loses the rule it ends with.
    for (const offer of payload.tools) expect(offer.description).toBe(tools.find((tool) => tool.name === offer.name)!.description);
    expect(payload.tools.find((tool) => tool.name === "losses_summary")!.inputJsonSchema).toMatchObject({ properties: { days: { type: "integer" } } });
    const without = buildRedactedOutboundPayload({ context: makeTestContext(), messages: [{ role: "user", text: "hi" }], tools },
      { allowedDataClasses: ["catalog_summary"], maxOutboundChars: 12_000 });
    expect(without.tools).toEqual([]);
  });

  it("keeps the named fields, turns ids into tokens and drops money, receipts and unnamed fields", () => {
    const input: ModelInput = {
      context: makeTestContext({ limits: { maxToolCalls: 4, maxRows: 25, canSeeCost: false } }),
      messages: [
        { role: "user", text: "What did we lose, and what is open?" },
        ...toolPair("c1", "losses_summary", {
          asOf: "2026-12-01T10:00:00Z", from: "2026-11-01T10:00:00Z", to: "2026-12-01T10:00:00Z", entryCount: 3,
          totals: [{ kind: "write_off", reason: "corked", entries: 2, wholeBottles: 2, volumeMl: 1500, evidenceIds: ["loss_total:t1"], unitCost: 12 }],
          entries: [{ eventId: IDS.eventId, bottleId: IDS.bottleId, kind: "write_off", reason: "corked", wine: "Barolo 2019 · 750 ml", occurredAt: "2026-11-20T10:00:00Z",
            volumeMl: 750, wholeBottle: true, hasNote: true, typedNote: "«cork taint, Ada at table 4»", note: "cork taint",
            evidenceIds: [`loss_event:${IDS.eventId}`], costCents: 2400, secretBlob: "do-not-leak" }],
        }),
        ...toolPair("c2", "open_bottle_age", {
          asOf: "2026-12-01T10:00:00Z", coverageScope: "active_places", checkAfterDays: 3, totals: { openBottles: 1, check: 1, recent: 0, unknown: 0 },
          bottles: [{ bottleId: IDS.bottleId, wine: "Barolo 2019 · 750 ml", place: "Bar", remainingMl: 300, capacityMl: 750, openedAt: "2026-11-25T10:00:00Z",
            daysOpen: 6, state: "check", evidenceIds: [`bottle:${IDS.bottleId}`], price: 55 }],
        }),
        ...toolPair("c3", "venue_overview", {
          asOf: "2026-12-01T10:00:00Z",
          places: { complete: true, activeRooms: 1, activeBins: 2, evidenceIds: [`place:${IDS.locationId}`], rooms: [{ placeId: IDS.locationId, name: "Cellar", activeBins: 2, evidenceIds: [`place:${IDS.locationId}`] }] },
          stock: { complete: true, coverageScope: "active_places", sealedPackages: 6, openBottles: 1, openRemainingMl: 300, wines: 2, evidenceIds: [`stock_lot:${IDS.lotId}@${IDS.locationId}`] },
        }),
        ...toolPair("c4", "venue_places", {
          asOf: "2026-12-01T10:00:00Z", youCan: { addPlaces: true, moveSealedBottles: false },
          places: [{ placeId: IDS.locationId, parentId: IDS.lotId, kind: "room", name: "Cellar", evidenceIds: [`place:${IDS.locationId}`], note: "do-not-leak" }],
        }),
        ...toolPair("c5", "venue_settings", {
          asOf: "2026-12-01T10:00:00Z", timeZone: "Europe/Paris", dayStartHour: 4, youCanEdit: false, notChosen: [], evidenceIds: [`venue_settings:${IDS.venue}:v3`],
          currency: "EUR", recordedCurrencies: ["EUR"],
        }),
      ],
      tools: [],
    };
    const payload = buildRedactedOutboundPayload(input, policy);
    const sent = JSON.stringify(payload.messages);
    for (const kept of ["corked", "1500", "Barolo 2019", "check", "daysOpen", "Cellar", "activeRooms", "sealedPackages", "openRemainingMl", "addPlaces", "Europe/Paris", "dayStartHour"]) expect(sent).toContain(kept);
    for (const gone of ["unitCost", "costCents", "price", "secretBlob", "do-not-leak", "INV-77", "$240", "sommelier@terroir.test",
      "currency", "recordedCurrencies", "EUR", IDS.bottleId, IDS.eventId, IDS.locationId, IDS.lotId, IDS.venue]) expect(sent).not.toContain(gone);
    expect(sent).not.toMatch(/cork taint|Ada|typedNote/);
    expect(sent).toContain("hasNote");
    const bottleToken = payload.refMap.idToToken.get(IDS.bottleId)!;
    const placeToken = payload.refMap.idToToken.get(IDS.locationId)!;
    expect(bottleToken).toMatch(/^ref_\d+$/);
    expect(sent).toContain(bottleToken);
    expect(sent).toContain(placeToken);
    expect(resolveTurnRefs({ bottleId: bottleToken }, payload.refMap)).toEqual({ bottleId: IDS.bottleId });
  });
});
