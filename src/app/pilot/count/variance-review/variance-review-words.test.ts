import { describe, expect, it } from "vitest";
import { COVERAGE_MESSAGES, SPLIT_COUNT_MESSAGE } from "@/adapters/pilot/reconciliation/live-window-coverage";
import * as sessions from "@/adapters/pilot/reconciliation/live-window-sessions";
import * as uncounted from "@/adapters/pilot/reconciliation/live-window-uncounted";
import type { UncomparedWine, VarianceReviewView } from "./variance-review-view";
import { recordWords, reviewNote, uncomparedReason, windowWords, wineLabel, wineNote } from "./variance-review-words";

const JARGON = /\b(?:pos|reconcil\w*|packages?|pkg|lots?|sessions?|cutoff|revisions?|variance|unavailable|scope|committed|opening|closing|unmapped)\b|_|[0-9a-f]{8}/i;
const wine: UncomparedWine = {
  packageId: "p", status: "unavailable", label: "Wine", citations: [], counted: 975, reason: "incomplete_history", message: "",
  window: { openingAt: "2026-12-19T23:00:00Z", cutoff: "2026-12-20T23:00:00Z", openingBasis: "count", closingSessionIds: ["b"] },
};
const messages = [...Object.values(COVERAGE_MESSAGES), SPLIT_COUNT_MESSAGE,
  ...[...Object.values(sessions), ...Object.values(uncounted)].flatMap((value: unknown) => typeof value === "string" ? [value] : [])];

describe("why a wine can’t be compared", () => {
  it("says every reason the server gives today in staff words", () => {
    expect(messages.length).toBeGreaterThan(18);
    for (const message of messages) {
      const told = uncomparedReason({ ...wine, message });
      expect(told, message).not.toMatch(JARGON);
      expect(told, message).toMatch(/^[A-Z].+\.$/);
    }
  });
  it("keeps what the reason says when only its terms are ours", () => {
    expect(uncomparedReason({ ...wine, message: COVERAGE_MESSAGES.missing_at_closing })).toBe("The first and last counts covered different bottles: stock that should still be here was not in the last count.");
    expect(uncomparedReason({ ...wine, message: COVERAGE_MESSAGES.received_not_counted })).toBe("A delivery of this wine arrived between the two counts but was not fully counted the last time.");
    expect(uncomparedReason({ ...wine, message: sessions.UNDONE_CLOSING })).toBe("This count was undone.");
    expect(uncomparedReason({ ...wine, message: sessions.MISSING_OPENING_UNCHECKED, window: { ...wine.window!, openingAt: null, openingBasis: "none" } }))
      .toBe("There’s no earlier count of this wine, and too much has changed to check whether its earlier deliveries were used up.");
    expect(uncomparedReason({ ...wine, message: sessions.MISSING_OPENING_ONE, window: { ...wine.window!, openingAt: null, openingBasis: "none" } })).toBe("There’s no earlier count to compare it with.");
  });
  it("falls back on what is known about the wine when a reason can’t be said plainly", () => {
    const message = "The ledger projection rejected session 4f2a.";
    expect(uncomparedReason({ ...wine, message })).toBe("The records between its two counts aren’t complete enough to compare.");
    expect(uncomparedReason({ ...wine, message, counted: null })).toBe("Nobody has counted this wine yet.");
    expect(uncomparedReason({ ...wine, message, window: { ...wine.window!, openingAt: null, openingBasis: "none" } })).toBe("There’s no earlier count to compare it with.");
    expect(uncomparedReason({ ...wine, message, reason: "ambiguous_revision" })).toBe("Some sales records for this wine don’t agree with each other.");
  });
  it("keeps report and wine notes plain, and never drops one silently", () => {
    const view: VarianceReviewView = { isSyntheticDemo: false, openingAt: "", cutoff: "", packages: [wine] };
    expect(reviewNote({ ...view, unavailableReason: `${sessions.REPORT_CUT_SHORT} ${uncounted.REPORT_DELIVERY_SINCE_COUNT}` })).toBe(
      "This period holds more counts or stock changes than can be read safely, so wines counted earlier in it may be missing from this report. At least one wine had a delivery after its last count. That delivery is not part of its comparison.",
    );
    expect(reviewNote({ ...view, unavailableReason: "The projection cutoff failed." })).toBe("Some records couldn’t be compared.");
    for (const waiting of ["No committed closing count session was found for this venue, so closing-shift reconciliation is unavailable.",
      "No committed closing count session matched the requested cutoff, so expected stock and variance are unavailable.",
      "The closing count session has no counted packages in scope."]) expect(reviewNote({ ...view, packages: [], unavailableReason: waiting }), waiting).toBeNull();
    expect(reviewNote({ ...view, packages: [], unavailableReason: "The projection cutoff failed." })).toBe("The counts couldn’t be compared this time.");
    expect(wineNote({ ...wine, note: uncounted.DELIVERY_SINCE_COUNT })).toBe("A delivery of this wine arrived after this count and has not been counted yet. It is not part of this comparison.");
    expect(wineNote({ ...wine, note: "event_kind changed" })).toBe("Something recorded after this count isn’t part of this comparison.");
    expect(wineNote(wine)).toBeNull();
  });
});

describe("names, records and times", () => {
  it("never shows part of an ID as a wine’s name", () => {
    expect(wineLabel("Package 00009101 · NV · 750 ml")).toBe("Wine with no name on record · NV · 750 ml");
    expect(wineLabel("Package Deal Red · 2021 · 750 ml")).toBe("Package Deal Red · 2021 · 750 ml");
  });
  it.each([
    ["movement", "Movement: receive", "3 pkg", "Delivery · 3 sealed"],
    ["movement", "Movement: correction", "-20 ml", "Stock correction · −20 ml"],
    ["movement", "Movement: reverse", "reverses 0000abcd", "Entry undone"],
    ["movement", "Movement: constructor", "5 ml", "Stock entry · 5 ml"],
    ["observation", "POS void · till-9", "150 ml · rev rev-1 (Check 4)", "Voided sale · 150 ml"],
    ["event", "Physical pour · bottle 0000abcd", "150 ml", "Pour · 150 ml"],
    ["event", "Event undo · bottle 0000abcd", "150 ml", "Entry undone · 150 ml"],
    ["link", "Sale-to-pour link", "links sale 0000abcd to pour 0000abce (counted once)", "Sale matched to its pour"],
    ["count", "Closing count event · 0000abcd", "1 sealed + 225 ml open", "Count · 1 sealed and 225 ml open"],
    ["count", "Closing count event · 0000abcd", "225 ml open", "Count · 225 ml open"],
    ["unknown", "Evidence 0000abcd", "Referenced evidence row", "Another record"],
  ])("names a %s record %s", (kind, label, detail, words) => {
    expect(recordWords({ id: "x", kind, label, detail, occurredAt: null })).toBe(words);
  });
  it("says which counts a wine was compared between", () => {
    const said = (change: Partial<NonNullable<UncomparedWine["window"]>>) => windowWords({ ...wine.window!, ...change }, "UTC")?.replace(/\s/g, " ");
    expect(said({})).toBe("Counted Dec 19, 11:00 PM, then Dec 20, 11:00 PM");
    expect(said({ openingBasis: "first_delivery" })).toBe("None in stock on Dec 19, 11:00 PM, then counted Dec 20, 11:00 PM");
    expect(said({ openingAt: null, openingBasis: "none" })).toBe("Counted Dec 20, 11:00 PM");
    expect(said({ openingAt: null, openingBasis: "none", closingSessionIds: [] })).toBe("Not counted by Dec 20, 11:00 PM");
    expect(windowWords({ ...wine.window!, cutoff: "soon" })).toBeNull();
    expect(windowWords(undefined)).toBeNull();
  });
});
