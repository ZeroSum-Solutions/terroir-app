import { describe, expect, it } from "vitest";
import { bottle, id, scope } from "./fixtures.test-helper";
import { canonicalCountSessionPayload, countSessionCommandSchema, countSessionSchema, matchCountSessionReceipt } from "./count-session";
import { matchesPhysicalReceipt } from "./physical-request";

function command() { return countSessionCommandSchema.parse({ version: 2, kind: "physical_count", ...scope, operationKey: id(20), sessionId: id(21),
  entries: [{ bottleId: bottle.bottleId, lotId: bottle.lotId, wineId: bottle.wineId,
    capturedCapacityMl: bottle.capturedCapacityMl, expectedVersion: bottle.stateVersion,
    expectedRemainingMl: bottle.remainingMl, expectedStatus: "open", targetRemainingMl: 350, note: null }],
  sealedEntries: [{ lotId: id(30), custodyLocationId: id(31), expectedPostingVersion: 2, expectedPackages: 6, targetPackages: 5, note: null }] }); }
function receipt() { const current = command(); return { version: 2, kind: "physical_count", ...scope,
  operationKey: current.operationKey, sessionId: current.sessionId, canonicalPayload: canonicalCountSessionPayload(current), replayed: false,
  entries: [{ entryOrdinal: 0, eventId: id(40), postState: { ...bottle, remainingMl: 350, stateVersion: bottle.stateVersion + 1 } }],
  sealedEntries: [{ entryOrdinal: 0, eventId: id(41), lotId: id(30), custodyLocationId: id(31), packageCount: 5, postingVersion: 3 }] }; }
describe("session-bound whole physical counts", () => {
  it("matches every open and sealed effect with exact session/payload/version identity", () => {
    expect(matchCountSessionReceipt(command(), receipt())).toBe(true);
    expect(matchCountSessionReceipt(command(), { ...receipt(), replayed: true })).toBe(true);
    for (const changed of [{ sessionId: id(99) }, { canonicalPayload: "{}" }, { entries: [] },
      { sealedEntries: [] }, { sealedEntries: [{ ...receipt().sealedEntries[0], packageCount: 6 }] },
      { sealedEntries: [{ ...receipt().sealedEntries[0], eventId: id(40) }] }]) {
      expect(matchCountSessionReceipt(command(), { ...receipt(), ...changed })).toBe(false);
    }
  });
  it("refuses duplicate lines, no lines, fractional packages and observations above capacity", () => {
    const current = command();
    for (const changed of [{ entries: [], sealedEntries: [] }, { entries: [...current.entries, ...current.entries] },
      { sealedEntries: [{ ...current.sealedEntries[0], targetPackages: 0.5 }] },
      { entries: [{ ...current.entries[0], targetRemainingMl: 751 }] }]) {
      expect(countSessionCommandSchema.safeParse({ ...current, ...changed }).success).toBe(false);
    }
  });
  it("keeps cutoff display bound to the exact snapshot and limits mixed selections to 100", () => {
    const session = { version: 1, kind: "count_session", sessionId: id(21), operationKey: id(20), scope,
      cutoff: "2026-10-11T23:00:00Z", bottles: [bottle], lots: [], replayed: false,
      display: { bottles: [{ bottleId: bottle.bottleId, locationLabel: "Original bar", wineName: "Original identity" }], lots: [] } };
    expect(countSessionSchema.parse(session).display?.bottles[0].locationLabel).toBe("Original bar");
    expect(countSessionSchema.safeParse({ ...session, display: { ...session.display,
      bottles: [{ ...session.display.bottles[0], bottleId: id(99) }] } }).success).toBe(false);
    const sealedEntries = Array.from({ length: 100 }, (_, index) => ({ ...command().sealedEntries[0], lotId: id(100 + index) }));
    expect(countSessionCommandSchema.safeParse({ ...command(), sealedEntries }).success).toBe(false);
  });
  it("requires the exact unchanged posting version for zero-difference sealed counts", () => {
    const current = command();
    const unchanged = countSessionCommandSchema.parse({ ...current, entries: [], sealedEntries:
      [{ ...current.sealedEntries[0], targetPackages: 6 }] });
    const result = { ...receipt(), entries: [], canonicalPayload: canonicalCountSessionPayload(unchanged), sealedEntries:
      [{ ...receipt().sealedEntries[0], packageCount: 6, postingVersion: 2 }] };
    expect(matchCountSessionReceipt(unchanged, result)).toBe(true);
    expect(matchCountSessionReceipt(unchanged, { ...result, sealedEntries: [{ ...result.sealedEntries[0], postingVersion: 3 }] })).toBe(false);
  });
  it("permits an explicitly selected sealed-only count without inventing an open bottle", () => {
    expect(countSessionCommandSchema.safeParse({ ...command(), entries: [] }).success).toBe(true);
  });
  it("requires begin-count receipts to match the operation, scope and selected physical IDs", () => {
    const request = { version: 1, actorUserId: id(90), scope, operationKey: id(20), action: "begin_count",
      command: { version: 1, bottleIds: [bottle.bottleId], lotIds: [id(30)] } };
    const session = { version: 1, kind: "count_session", sessionId: id(21), operationKey: id(20),
      scope, cutoff: "2026-10-11T23:00:00Z", bottles: [bottle],
      lots: [{ lotId: id(30), custodyLocationId: id(31), packageCount: 6, postingVersion: 2 }] };
    expect(countSessionSchema.safeParse(session).success).toBe(true);
    expect(matchesPhysicalReceipt(request, session)).toBe(true);
    const expanded = { ...session, lots: [...session.lots, { ...session.lots[0], custodyLocationId: id(32), packageCount: 4 }] };
    expect(matchesPhysicalReceipt(request, expanded)).toBe(true);
    expect(matchesPhysicalReceipt(request, { ...expanded, lots: [...expanded.lots, { ...session.lots[0], lotId: id(99) }] })).toBe(false);
    expect(matchesPhysicalReceipt(request, { ...expanded, lots: [...expanded.lots, expanded.lots[0]] })).toBe(false);
    expect(matchesPhysicalReceipt(request, { ...session, operationKey: id(99) })).toBe(false);
    expect(matchesPhysicalReceipt(request, { ...session, bottles: [] })).toBe(false);
    expect(matchesPhysicalReceipt(request, { ...session, scope: { ...scope, venueId: id(99) } })).toBe(false);
  });
});
