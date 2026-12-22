import { describe, expect, it } from "vitest";

import type { ModelInput } from "@/domains/agents/model";
import {
  CATALOG_CALL_ID,
  CATALOG_TOOL_NAME,
  DEFAULT_RECEIVE_SOURCE_REF,
  handleReceivingStep,
  parseReceivingIntent,
} from "./index";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CATALOG_SPEC = { name: CATALOG_TOOL_NAME, description: "catalog", inputJsonSchema: {} };
const BAROLO = {
  approvalId: id(801),
  packageId: id(201),
  wineId: id(101),
  wine: "Domaine Alpha · Reserve Barolo · 2020 · 750 ml",
  packageKind: "bottle",
  volumeMl: 750,
  vintage: 2020 as const,
};
const CHABLIS = {
  approvalId: id(802),
  packageId: id(202),
  wineId: id(102),
  wine: "Domaine Beta · Grand Cru Chablis · 2021 · 750 ml",
  packageKind: "bottle",
  volumeMl: 750,
  vintage: 2021 as const,
};

function makeInput(text: string, overrides: Partial<ModelInput> = {}): ModelInput {
  return {
    context: {
      version: 1,
      actor: { userId: id(10), memberId: id(11), role: "staff", capabilities: ["can_view_catalog", "can_receive"], grantRevision: "g1" },
      place: { businessId: id(1), venueId: id(2), timezone: "UTC" },
      screen: { route: "/pilot/today" },
      conversation: { id: id(90), turn: 1 },
      limits: { maxToolCalls: 4, maxRows: 50, canSeeCost: false },
      policyRevision: "p1",
    },
    tools: [CATALOG_SPEC],
    messages: [{ role: "user", text }],
    ...overrides,
  };
}

function withCatalogResult(text: string, payload: unknown, overrides: Partial<ModelInput> = {}): ModelInput {
  return makeInput(text, {
    ...overrides,
    messages: [
      { role: "user", text },
      { role: "assistant", callId: CATALOG_CALL_ID, text: JSON.stringify({ tool: CATALOG_TOOL_NAME, input: { query: "Barolo" } }) },
      { role: "tool", callId: CATALOG_CALL_ID, text: JSON.stringify(payload) },
    ],
  });
}

describe("parseReceivingIntent", () => {
  it("parses bottle, case, vintage, volume, and reference tokens cleanly", () => {
    expect(parseReceivingIntent("Receive 6 bottles of Barolo")).toEqual({
      kind: "receive", quantity: 6, rawQuantity: "6", unit: "bottle", wineQuery: "Barolo",
      packageKind: "bottle", rawQuery: "Receive 6 bottles of Barolo",
    });
    expect(parseReceivingIntent("received 2 cases of Chablis")).toEqual({
      kind: "receive", quantity: 2, rawQuantity: "2", unit: "case", wineQuery: "Chablis",
      rawQuery: "received 2 cases of Chablis",
    });
    expect(parseReceivingIntent("I received 12 bottles of Domaine Alpha Reserve Barolo 2020 750ml ref INV-42")).toEqual({
      kind: "receive", quantity: 12, rawQuantity: "12", unit: "bottle", wineQuery: "Domaine Alpha Reserve Barolo",
      vintage: 2020, volumeMl: 750, packageKind: "bottle", sourceRef: "INV-42",
      rawQuery: "I received 12 bottles of Domaine Alpha Reserve Barolo 2020 750ml ref INV-42",
    });
  });

  it("ignores non-receiving queries", () => {
    for (const text of ["What's in stock?", "I counted 6 bottles of Barolo", "Why are we short?", "What did we receive?"]) {
      expect(parseReceivingIntent(text)).toBeNull();
    }
  });
});

describe("handleReceivingStep", () => {
  it("calls catalog_search on step 1 with separated wine query, vintage, volume, and packageKind", () => {
    const intent = parseReceivingIntent("Receive 6 bottles of Barolo 2020 750ml")!;
    expect(handleReceivingStep(makeInput(intent.rawQuery), intent)).toEqual({
      kind: "tool",
      callId: CATALOG_CALL_ID,
      name: CATALOG_TOOL_NAME,
      input: { query: "Barolo", vintage: 2020, volumeMl: 750, packageKind: "bottle" },
    });
  });

  it("proposes receive.commit on a single non-truncated match without fabricating private cost", () => {
    const intent = parseReceivingIntent("Receive 6 bottles of Barolo")!;
    const step = handleReceivingStep(withCatalogResult(intent.rawQuery, {
      data: { asOf: "2026-12-20T12:00:00Z", match: "close", wines: [BAROLO], matched: 1, approvedPackages: 2 },
      truncated: false,
    }), intent);
    expect(step).toEqual({
      kind: "propose",
      intent: {
        kind: "receive.commit",
        approvalId: BAROLO.approvalId,
        packageId: BAROLO.packageId,
        packageCount: "6",
        sourceRef: DEFAULT_RECEIVE_SOURCE_REF,
      },
    });
    if (step.kind === "propose") {
      expect(Object.keys(step.intent as Record<string, unknown>)).not.toContain("cost");
      expect(Object.keys(step.intent as Record<string, unknown>)).not.toContain("draftId");
    }
  });

  it("asks to clarify when catalog results are truncated, ambiguous, mismatched, or in cases", () => {
    const bottleIntent = parseReceivingIntent("Receive 6 bottles of Barolo")!;
    const truncated = handleReceivingStep(withCatalogResult(bottleIntent.rawQuery, {
      data: { asOf: "2026-12-20T12:00:00Z", match: "close", wines: [BAROLO], matched: 2, approvedPackages: 10 },
      truncated: true,
    }), bottleIntent);
    expect(truncated.kind).toBe("say");
    if (truncated.kind === "say") expect(truncated.text).toContain("2 wines match that. Which one arrived?");

    const mismatchIntent = parseReceivingIntent("Receive 6 bottles of Barolo 2018")!;
    const mismatched = handleReceivingStep(withCatalogResult(mismatchIntent.rawQuery, {
      data: { asOf: "2026-12-20T12:00:00Z", match: "partial", wines: [BAROLO], matched: 1, approvedPackages: 2 },
      truncated: false,
    }), mismatchIntent);
    expect(mismatched.kind).toBe("say");
    if (mismatched.kind === "say") expect(mismatched.text).toContain("its vintage, size or container differs from what you said");

    const caseIntent = parseReceivingIntent("Received 2 cases of Chablis")!;
    const caseStep = handleReceivingStep(withCatalogResult(caseIntent.rawQuery, {
      data: { asOf: "2026-12-20T12:00:00Z", match: "close", wines: [CHABLIS], matched: 1, approvedPackages: 2 },
      truncated: false,
    }), caseIntent);
    expect(caseStep.kind).toBe("say");
    if (caseStep.kind === "say") expect(caseStep.text).toContain("so say how many bottles arrived");
  });

  it("refuses invalid quantities, refused tool output, and missing receiving permission", () => {
    const zeroIntent = parseReceivingIntent("Receive 0 bottles of Barolo")!;
    const zeroStep = handleReceivingStep(withCatalogResult(zeroIntent.rawQuery, {
      data: { asOf: "2026-12-20T12:00:00Z", match: "close", wines: [BAROLO], matched: 1, approvedPackages: 2 },
      truncated: false,
    }), zeroIntent);
    expect(zeroStep.kind).toBe("say");
    if (zeroStep.kind === "say") expect(zeroStep.text).toContain("whole number, 1 or more");

    const validIntent = parseReceivingIntent("Receive 6 bottles of Barolo")!;
    const refusedTool = handleReceivingStep(withCatalogResult(validIntent.rawQuery, { refused: "forbidden" }), validIntent);
    expect(refusedTool).toEqual({ kind: "say", text: "The wine list couldn’t be read, so no delivery was prepared." });

    const unreadable = handleReceivingStep(withCatalogResult(validIntent.rawQuery, { data: { asOf: 1 }, truncated: false }), validIntent);
    expect(unreadable).toEqual({ kind: "say", text: "The wine list couldn’t be read just now, so no delivery was prepared. Try again in a moment." });

    const noPerm = handleReceivingStep(withCatalogResult(validIntent.rawQuery, {
      data: { asOf: "2026-12-20T12:00:00Z", match: "close", wines: [BAROLO], matched: 1, approvedPackages: 2 },
      truncated: false,
    }, {
      context: { ...makeInput(validIntent.rawQuery).context, actor: { ...makeInput(validIntent.rawQuery).context.actor, capabilities: ["can_view_catalog"] } },
    }), validIntent);
    expect(noPerm).toEqual({ kind: "say", text: "Receiving is not assigned to you here, so a delivery can’t be prepared. Ask the restaurant’s owner if you need it." });
  });
});
