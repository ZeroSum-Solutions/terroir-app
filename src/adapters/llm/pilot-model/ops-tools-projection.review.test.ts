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
  it("removes amounts, a phone number and a bare record id typed into a place name", () => {
    const names = send("venue_places", { asOf: "2026-12-01T10:00:00Z", places: [{ placeId: IDS.locationId, parentId: null, kind: "room", name: "Cellar · invoice INV-77 · $240", evidenceIds: [] }] });
    expect(names).toContain("Cellar");
    expect(names).not.toMatch(/INV-77|\$240/);
    const typed = "Cellar · JPY4800 · price USD -1200 · -$35 · 415-555-0100 · 0123456789abcdef0123456789abcdef";
    const age = send("open_bottle_age", { asOf: "2026-12-01T10:00:00Z", bottles: [{ bottleId: IDS.bottleId, wine: "W", place: typed, remainingMl: 1, capacityMl: 2, openedAt: null, daysOpen: null, state: "unknown", evidenceIds: [] }] });
    const overview = send("venue_overview", { asOf: "2026-12-01T10:00:00Z", places: { complete: true, activeRooms: 1, activeBins: 0, rooms: [{ placeId: IDS.locationId, name: typed, activeBins: 0, evidenceIds: [] }], evidenceIds: [] } });
    for (const out of [age, overview]) { expect(out).toContain("Cellar"); expect(out).not.toMatch(/4800|1200|35|0100|abcdef/); }
  });

  it.each([4, null])("sends the count of bottles the read could not see (%s) for both tools", (count) => {
    for (const tool of ["open_bottle_age", "venue_overview"]) {
      expect(send(tool, { asOf: "2026-12-01T10:00:00Z", uncountedBottles: { count } })).toContain(`uncountedBottles\\":{\\"count\\":${count}}`);
    }
  });

  it("gives no list of rooms for a section that could not be totalled", () => {
    const sent = send("venue_overview", { asOf: "2026-12-01T10:00:00Z", places: { complete: false, reason: "Too many." } });
    expect(sent).toContain("Too many.");
    expect(sent).not.toContain("rooms");
  });

  it("knows every token it shows, also the parent of a place whose own row was cut", () => {
    const parent = "00000000-0000-4000-8000-000000000999";
    const input: ModelInput = { context: makeTestContext(), tools: [], messages: [{ role: "user", text: "q" }, ...toolPair("venue_places", { asOf: "2026-12-01T10:00:00Z",
      places: [{ placeId: IDS.locationId, parentId: parent, kind: "bin", name: "Rack 1", evidenceIds: [] }] })] };
    const { refMap } = buildRedactedOutboundPayload(input, policy);
    expect(refMap.idToToken.get(parent)).toMatch(/^ref_\d+$/);
    expect(refMap.idToToken.get(IDS.locationId)).toMatch(/^ref_\d+$/);
  });

  it.each([
    ["Domaine · Price - 1er Cru · 2022 · 750 ml", "Domaine · Price - 1er Cru · 2022 · 750 ml"],
    ["Barolo · price - 12.50 · 2019", "Barolo · 2019"], ["Barolo · price 12each · 2019", "Barolo · each · 2019"],
    ["Barolo · +14155550100", "Barolo"], ["Barolo 2019 (415) 555-0100", "Barolo 2019"], ["Barolo 2019 415-555-0100", "Barolo 2019"],
    ["Barolo +1 415 555 0100", "Barolo"], ["Bin 1234-415-555-0100", "Bin 1234"],
  ])("cleans %s without eating the wine's name", (typed, kept) => {
    expect(sanitizePrivateTitle(typed)).toBe(kept);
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
