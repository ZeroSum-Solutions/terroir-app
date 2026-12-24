import { describe, expect, it } from "vitest";

import type { ModelInput } from "@/domains/agents/model";
import { buildRedactedOutboundPayload, DEFAULT_ALLOWED_DATA_CLASSES } from "./index";
import { sanitizePrivateTitle } from "./title-sanitize";
import { makeTestContext, TEST_IDS as IDS } from "./pilot-model.test-helper";

const policy = { allowedDataClasses: DEFAULT_ALLOWED_DATA_CLASSES, maxOutboundChars: 60_000 };
const toolPair = (tool: string, data: Record<string, unknown>) => [
  { role: "assistant" as const, callId: "c", text: JSON.stringify({ tool, input: {} }) },
  { role: "tool" as const, callId: "c", text: JSON.stringify({ data, truncated: false }) },
];
const send = (tool: string, data: Record<string, unknown>) => {
  const input: ModelInput = { context: makeTestContext(), messages: [{ role: "user", text: "q" }, ...toolPair(tool, data)], tools: [] };
  return JSON.stringify(buildRedactedOutboundPayload(input, policy).messages);
};

describe("ops tools projection review fixes", () => {
  it("removes yen and dinar amounts and prices typed into a note or a place name, and keeps the note delimiters", () => {
    const loss = send("losses_summary", { asOf: "2026-12-01T10:00:00Z", from: "2026-11-01T10:00:00Z", to: "2026-12-01T10:00:00Z", entryCount: 1, totals: [],
      entries: [{ eventId: IDS.eventId, bottleId: IDS.bottleId, kind: "waste", reason: null, wine: "W", occurredAt: "2026-11-20T10:00:00Z", volumeMl: 50, wholeBottle: false,
        typedNote: "«corked, supplier abc»", evidenceIds: [] }] });
    expect(loss).toContain("«corked");
    expect(loss).toMatch(/»/);
    for (const note of ["cost JPY 4800", "price 45 KWD", "paid JPY4800", "paid 45KWD"]) {
      const out = send("losses_summary", { entries: [{ eventId: IDS.eventId, bottleId: IDS.bottleId, kind: "waste", typedNote: `«${note}»` }] });
      expect(out).not.toMatch(/4800|45/);
    }
    const names = send("venue_places", { asOf: "2026-12-01T10:00:00Z", places: [{ placeId: IDS.locationId, parentId: null, kind: "room", name: "Cellar · invoice INV-77 · $240", evidenceIds: [] }] });
    expect(names).toContain("Cellar");
    expect(names).not.toMatch(/INV-77|\$240/);
    const typed = "Cellar · JPY4800";
    const age = send("open_bottle_age", { asOf: "2026-12-01T10:00:00Z", bottles: [{ bottleId: IDS.bottleId, wine: "W", place: typed, remainingMl: 1, capacityMl: 2, openedAt: null, daysOpen: null, state: "unknown", evidenceIds: [] }] });
    const overview = send("venue_overview", { asOf: "2026-12-01T10:00:00Z", places: { complete: true, activeRooms: 1, activeBins: 0, rooms: [{ placeId: IDS.locationId, name: typed, activeBins: 0, evidenceIds: [] }], evidenceIds: [] } });
    for (const out of [age, overview]) { expect(out).toContain("Cellar"); expect(out).not.toContain("4800"); }
  });

  it("keeps the minus of a floor below ground", () => {
    expect(sanitizePrivateTitle("-1 Cellar")).toBe("-1 Cellar");
    expect(sanitizePrivateTitle("- Cellar -")).toBe("Cellar");
  });

  it("does not call a complete overview truncated for a long citation list, and says when rooms were cut", () => {
    const rooms = (n: number) => Array.from({ length: n }, (_, i) => ({ placeId: IDS.locationId, name: `R${i}`, activeBins: 0, evidenceIds: [`place:${i}`] }));
    const cites = Array.from({ length: 60 }, (_, i) => `place:${i}`);
    const make = (n: number) => ({ asOf: "2026-12-01T10:00:00Z", places: { complete: true, activeRooms: n, activeBins: 0, rooms: rooms(n), evidenceIds: cites } });
    const input = (n: number): ModelInput => ({ context: makeTestContext(), messages: [{ role: "user", text: "q" }, ...toolPair("venue_overview", make(n))], tools: [] });
    const few = JSON.stringify(buildRedactedOutboundPayload(input(3), policy).messages);
    expect(few).not.toMatch(/truncated\\?":\s*true/);
    const many = JSON.stringify(buildRedactedOutboundPayload(input(45), policy).messages);
    expect(many).toContain("roomsNotShown");
    expect(many).toMatch(/truncated\\?":\s*true/);
  });
});
