import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildDemoClosingShiftInput, buildDemoClosingShiftWindow, buildIncompleteHistoryDemoWindow, runScopedReconciliation } from "@/adapters/pilot/reconciliation";
import { NO_SALES_ACCESS, TWO_COUNTS_NEEDED } from "@/domains/pilot/reconciliation/plain-words";
import { cleanup, click, mount } from "@/test/render";
import { VarianceReviewPanel } from "./variance-review-panel";
import type { ComparedWine, UncomparedWine, VarianceReviewView } from "./variance-review-view";

vi.mock("motion/react", () => ({ motion: { button: ({ children, whileTap: _tap, transition: _transition, ...dom }: Record<string, unknown>) => createElement("button", dom, children as ReactNode) } }));
beforeEach(() => { vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as MediaQueryList); });
afterEach(async () => { await cleanup(); vi.restoreAllMocks(); });

const window_ = { openingAt: "2026-12-19T23:00:00.000000Z", cutoff: "2026-12-20T23:00:00.000000Z", openingBasis: "count", closingSessionIds: ["b"] };
const compared = (label: string, expected: number, counted: number, extra: Partial<ComparedWine> = {}): ComparedWine => ({
  status: "available", packageId: label, label, citations: [], linkedCount: 0, candidates: [], window: window_,
  expected, counted, variance: counted - expected, unexplained: counted - expected, ...extra,
});
const uncompared = (label: string, extra: Partial<UncomparedWine> = {}): UncomparedWine => ({
  status: "unavailable", packageId: label, label, citations: [], window: window_, counted: 750, reason: "incomplete_history",
  message: "Two counts of this wine carry the same time, so expected stock and variance are unavailable.", ...extra,
});
const view = (packages: VarianceReviewView["packages"], extra: Partial<VarianceReviewView> = {}): VarianceReviewView => ({
  isSyntheticDemo: false, openingAt: window_.openingAt, cutoff: window_.cutoff, posIncluded: true, packages, ...extra,
});
const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s/g, " ") ?? "";
const summary = (container: Element) => text(container.querySelector("[data-variance-summary]"));
const row = (container: Element, id: string) => container.querySelector(`[data-package-id="${id}"]`)!;
const figures = (item: Element) => [...item.querySelectorAll("dl > div")].map(figure => text(figure));
/** "375 ml short" → 375; "2,250 ml" → 2250. */
const amount = (node: Element) => Number(/([\d,]+) ml/.exec(text(node))![1].replace(/,/g, ""));

describe("VarianceReviewPanel", () => {
  it("lists short, then over, then what couldn’t be compared with why, then matching", async () => {
    const container = await mount(<VarianceReviewPanel timeZone="UTC" view={view([
      compared("Match", 750, 750), uncompared("Unknown"), compared("Over", 750, 770), compared("Little short", 750, 700), compared("Very short", 1500, 100),
    ])} />);
    expect([...container.querySelectorAll("[data-package-id]")].map(item => item.getAttribute("data-package-id"))).toEqual(["Very short", "Little short", "Over", "Unknown", "Match"]);
    expect(summary(container)).toBe("2 wines short, 1 over, 1 couldn’t be compared, 1 matches.");
    expect(text(container.querySelector("[data-variance-window]"))).toBe("From Dec 19, 11:00 PM to Dec 20, 11:00 PM. Each wine is compared between its own two counts.");
    expect(figures(row(container, "Very short"))).toEqual(["Expected1,500 ml", "Counted100 ml", "Gap1,400 ml short"]);
    expect(figures(row(container, "Over"))).toEqual(["Expected750 ml", "Counted770 ml", "Gap20 ml over"]);
    expect(figures(row(container, "Unknown"))).toEqual(["ExpectedNot known", "Counted750 ml", "GapNot known"]);
    expect(text(row(container, "Unknown").querySelector("[data-variance-reason]"))).toBe("Two counts of this wine carry the same time.");
    expect(figures(row(container, "Match"))).toEqual(["Expected750 ml", "Counted750 ml", "GapNone"]);
    expect(row(container, "Match").closest("details")!.open).toBe(false);
  });

  it("shows explained parts and the rest adding up to the gap, from the worked example", async () => {
    const container = await mount(<VarianceReviewPanel view={buildDemoClosingShiftWindow()} timeZone="UTC" />);
    const wine = container.querySelector("[data-package-id]")!;
    expect(figures(wine)).toEqual(["Expected1,350 ml", "Counted975 ml", "Gap375 ml short"]);
    const causes = [...wine.querySelectorAll("[data-variance-cause]")];
    expect(causes.map(text)).toEqual(["May be a pour with no matching sale150 ml", "May be a voided or refunded sale150 ml"]);
    const rest = wine.querySelector("[data-variance-unexplained]")!;
    expect(text(rest)).toBe("Not explained yet75 ml");
    expect(causes.reduce((sum, item) => sum + amount(item), 0) + amount(rest)).toBe(amount(wine.querySelector("dl > div:last-child dd")!));
    expect(text(container)).toContain("This is an invented example, not your stock.");
    expect(text(container)).toContain("1 sale is matched to a pour, so each is counted once.");
    expect(text(container)).toContain("Pour · 150 ml · Dec 20,");
  });

  it("shows no ID, raw time or system word anywhere, in text or labels", async () => {
    const nameless = runScopedReconciliation(buildDemoClosingShiftInput());
    const incomplete = runScopedReconciliation(buildDemoClosingShiftInput(), { historyIncomplete: true });
    for (const shown of [buildDemoClosingShiftWindow(), buildIncompleteHistoryDemoWindow(), nameless, incomplete]) {
      const container = await mount(<VarianceReviewPanel view={shown} timeZone="UTC" />);
      const read = [text(container), ...[...container.querySelectorAll("*")].flatMap(node => ["aria-label", "title", "datetime", "href", "alt"].flatMap(name => node.getAttribute(name) ?? []))].join("\n");
      expect(read).not.toMatch(/[0-9a-f]{8}|\d{4}-\d{2}-\d{2}|\d{2}:\d{2}:\d{2}|_|\bUTC\b/i);
      expect(read).not.toMatch(/reconcil|variance|attributed|unavailable|evidence|cutoff|\bPOS\b|\bpackage\b|\brev\b|synthetic closing|linked/i);
      expect(container.querySelector("svg, canvas, img")).toBeNull();
      await cleanup();
    }
  });

  it("says when nothing explains a gap, and names competing records without giving them an amount", async () => {
    const container = await mount(<VarianceReviewPanel view={view([
      compared("Bare", 750, 700), compared("Full", 750, 600, { unexplained: 0, candidates: [{ kind: "unmatched_pour", attributedMl: -150 }, { kind: "late_receipt", attributedMl: 0 }] }),
    ])} />);
    expect(text(row(container, "Bare"))).toContain("Nothing on record explains it.Not explained yet50 ml");
    expect(text(row(container, "Full"))).toContain("Not explained yet0 ml");
    expect(text(row(container, "Full"))).toContain("Also on record, but none of the gap is put down to it: a delivery recorded late.");
    expect(row(container, "Full").querySelectorAll("[data-variance-cause]")).toHaveLength(1);
    expect(text(container)).toContain("on this device’s clock");
  });

  it("calls a mix-up with another size or vintage possible, with no amount, and leaves the whole gap open", async () => {
    const container = await mount(<VarianceReviewPanel view={view([
      compared("Short", 3750, 3000, { unexplained: -750, candidates: [{ kind: "late_receipt", attributedMl: 0 }, { kind: "wrong_package_or_vintage", attributedMl: 0 }] }),
    ])} />);
    const said = text(row(container, "Short"));
    expect(said).toContain("Nothing on record explains it.Not explained yet750 ml");
    expect(said).toContain("none of the gap is put down to it: a delivery recorded late.");
    expect(said).toContain("It’s possible this wine was mixed up with another size or vintage of it during the count. That’s only a guess.");
    expect(said).not.toMatch(/\b0 ml/);
    expect(row(container, "Short").querySelectorAll("[data-variance-cause]")).toHaveLength(0);
  });

  it("calls a second record of a kind already given an amount another one", async () => {
    const container = await mount(<VarianceReviewPanel view={view([
      compared("A", 750, 600, { unexplained: 0, candidates: [{ kind: "unmatched_pour", attributedMl: -150 }, { kind: "unmatched_pour", attributedMl: 0 }] }),
      compared("B", 750, 600, { unexplained: 0, candidates: [{ kind: "reversal_of_earlier_window", attributedMl: -150 }, { kind: "reversal_of_earlier_window", attributedMl: 0 }] }),
    ])} />);
    expect(text(row(container, "A"))).toContain("May be a pour with no matching sale150 ml");
    expect(text(row(container, "B"))).toContain("put down to it: another entry undone from before the first count.");
    expect(text(row(container, "A"))).toContain("none of the gap is put down to it: another pour with no matching sale.");
  });

  it("says whose clock the times are on even when nothing could be compared, and only then", async () => {
    const clock = "Times are on this device’s clock.";
    const own = await mount(<VarianceReviewPanel view={view([uncompared("A")])} />);
    expect(text(own)).toContain("Counted Dec"); expect(text(own)).toContain(clock); await cleanup();
    const zoned = await mount(<VarianceReviewPanel view={view([uncompared("A")])} timeZone="UTC" />); expect(text(zoned)).not.toContain("clock"); await cleanup();
    const empty = await mount(<VarianceReviewPanel view={view([])} />); expect(text(empty)).not.toContain("clock");
  });

  it("puts matching wines under a heading of their own", async () => {
    const container = await mount(<VarianceReviewPanel view={view([compared("A", 5, 5)])} />);
    expect([...container.querySelectorAll("h3, h4, h5")].map(node => `${node.tagName} ${text(node)}`)).toEqual(["H3 How your last counts compare", "H4 Matching (1)", "H5 A"]);
  });

  it("covers everything matching, no earlier count, no counts at all and no access to sales", async () => {
    const shown = async (value: VarianceReviewView) => { const container = await mount(<VarianceReviewPanel view={value} />); const said = { summary: summary(container), all: text(container), rows: container.querySelectorAll("[data-package-id]").length }; await cleanup(); return said; };
    expect((await shown(view([compared("A", 5, 5), compared("B", 0, 0)]))).summary).toBe("Everything matches: 2 wines.");
    expect((await shown(view([compared("A", 5, 5), uncompared("B")]))).summary).toBe("Everything that could be compared matches: 1 wine. 1 couldn’t be compared.");
    expect((await shown(view([uncompared("A", { reason: "ambiguous_revision", window: { ...window_, openingAt: null, openingBasis: "none" } })]))).summary).toBe("1 wine couldn’t be compared.");
    expect((await shown(view([uncompared("A"), uncompared("B")]))).summary).toBe("None of the 2 wines could be compared.");
    const first = await shown(view([uncompared("A", { window: { ...window_, openingAt: null, openingBasis: "none" }, message: "Opening count is missing for every package in the closing count, so expected stock and variance are unavailable." })],
      { unavailableReason: "Opening count is missing for every package in the closing count, so expected stock and variance are unavailable." }));
    expect(first.summary).toBe("There’s nothing to compare yet."); expect(first.all).toContain("There’s no earlier count to compare it with."); expect(first.all).not.toContain("Some records couldn’t");
    const none = await shown(view([], { unavailableReason: "No committed closing count session was found for this venue, so closing-shift reconciliation is unavailable." }));
    expect(none.summary).toBe("There’s nothing to compare yet."); expect(none.all).toContain(TWO_COUNTS_NEEDED);
    const denied = await shown(view([uncompared("A", { message: "POS reconciliation access is not assigned." })], { posIncluded: false, unavailableReason: "POS reconciliation access is not assigned." }));
    expect(denied.summary).toBe(NO_SALES_ACCESS); expect(denied.rows).toBe(0); expect(denied.all).not.toContain("nothing to compare");
  });

  it("says what the report leaves out: unmatched sales, a later delivery and a wine nobody counted", async () => {
    const container = await mount(<VarianceReviewPanel timeZone="UTC" view={view([
      compared("A", 750, 700, { note: "A delivery of this wine arrived after this count and has not been counted yet." }),
      uncompared("B", { counted: null, message: "A delivery of this wine arrived and no count has covered the wine since, so expected stock and variance are unavailable.", window: { ...window_, openingAt: null, openingBasis: "none", closingSessionIds: [] } }),
    ], { unmappedPos: { status: "unavailable" } })} />);
    expect(text(container)).toContain("Sales that aren’t matched to a wine couldn’t be checked.");
    expect(text(row(container, "A").querySelector('[role="note"]'))).toBe("A delivery of this wine arrived after this count and has not been counted yet.");
    expect(figures(row(container, "B"))).toEqual(["ExpectedNot known", "CountedNot counted", "GapNot known"]);
    expect(text(row(container, "B"))).toContain("Not counted by Dec 20, 11:00 PM");
  });

  it("shows a long group eight at a time", async () => {
    const container = await mount(<VarianceReviewPanel view={view(Array.from({ length: 11 }, (_, index) => compared(`W${index}`, 750, 700 - index)))} />);
    expect(container.querySelectorAll("[data-package-id]")).toHaveLength(8);
    const more = container.querySelector("button")!; expect(more.textContent).toBe("Show 3 more");
    await click(more); expect(container.querySelectorAll("[data-package-id]")).toHaveLength(11); expect(more.textContent).toBe("Show fewer");
  });
});
