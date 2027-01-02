import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PurchasingRow } from "@/domains/analytics/market/history";
import { PurchasingClient } from "./purchasing-client";
import { BUSINESS, figures, id, NONE, OTHER_VENUE, point, row, VENUE } from "./purchasing.fixtures.test-helper";

vi.mock("motion/react", () => ({
  motion: {
    button: function MockButton(props: Record<string, unknown>) {
      const { children, whileTap: _w, transition: _t, ...dom } = props;
      return createElement("button", dom, children as ReactNode);
    },
  },
}));

const MAIN = { businessId: BUSINESS, venueId: VENUE };
let root: Root, container: HTMLDivElement;
let requests: { url: string; answer: (status: number, body: unknown) => Promise<void> }[];

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({
    matches: false,
    media: "",
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: () => true,
  });
  requests = [];
  vi.stubGlobal("fetch", vi.fn((url: string) => new Promise<Response>((resolve) => {
    requests.push({ url, answer: (status, body) => act(async () => { resolve(new Response(JSON.stringify(body), { status })); }) });
  })));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const render = (scope: { businessId: string; venueId: string } = MAIN) => act(async () => root.render(<PurchasingClient initialScope={scope} />));
const last = () => requests[requests.length - 1];
async function show(rows: PurchasingRow[]) { await render(); await last().answer(200, figures(rows)); }
const wines = () => [...container.querySelectorAll("h3")].map((item) => item.textContent);
const box = () => container.querySelector<HTMLInputElement>("input[type='search']");
const filterGroup = () => container.querySelector("[role='group'][aria-label='Filter wines']");
const filterButtons = () => [...(filterGroup()?.querySelectorAll("button") ?? [])];
const chip = (prefix: string) => filterButtons().find((item) => item.textContent?.startsWith(prefix));
const pressChip = (prefix: string) => act(async () => chip(prefix)!.click());
const button = (text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent?.startsWith(text));
const press = (text: string) => act(async () => button(text)!.click());
const type = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box(), value);
  box()!.dispatchEvent(new Event("input", { bubbles: true }));
});

describe("PurchasingList buyer filter chips and inline clear", () => {
  it("hides the filter bar when all wines belong to one group with no cost increases", async () => {
    await show([row(1), row(2)]);
    expect(filterGroup()).toBeNull();
  });

  it("shows live group and Cost up counts, combines with folded search, closes hidden details, and toggles back to All", async () => {
    await show([
      row(1, { producerName: "Domaine Étoile", wineName: "Cuvée Réserve", onHand: NONE, daysOfSupply: { state: "known", days: 0 } }),
      row(2, {
        wineName: "Barolo",
        daysOfSupply: { state: "known", days: 5 },
        cost: { state: "compared", latest: point("2400", 1), previous: point("2000", 2), changeMinor: "400", changePercent: "20.0" },
      }),
      row(3, {
        wineName: "Riesling",
        usageMl: 0,
        daysOfSupply: { state: "no_usage" },
        cost: { state: "compared", latest: point("1400", 1), previous: point("1500", 2), changeMinor: "-100", changePercent: "-6.7" },
      }),
    ]);

    expect(filterButtons().map((item) => item.textContent)).toEqual([
      "All (3)",
      "None left (1)",
      "Running down (1)",
      "Not poured in the last 28 days (1)",
      "Cost up (1)",
    ]);

    // Every filter chip meets the 44px phone-first target and has no forbidden layout classes.
    for (const control of filterButtons()) {
      expect(control.className).toContain("min-h-11");
      expect(control.className).toContain("focus-ring");
    }
    expect(container.innerHTML).not.toMatch(/whitespace-nowrap|min-w-\[/);

    // Open details on Cuvée Réserve, then filter to Cost up -> detail closes cleanly.
    await press("Show details");
    expect(container.querySelector("[aria-expanded='true']")).not.toBeNull();
    await pressChip("Cost up");
    expect(wines()).toEqual(["Barolo"]);
    expect(chip("Cost up")?.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector("[aria-expanded='true']")).toBeNull();
    expect(container.textContent).toContain("Showing 1 of 3 wines");

    // Combine with folded search that matches nothing in Cost up -> Clear filters resets both and focuses search.
    await type("etoile");
    expect(wines()).toEqual([]);
    expect(container.textContent).toContain("No wine matches these filters.");
    expect(chip("None left")?.textContent).toBe("None left (1)");
    expect(chip("Cost up")?.textContent).toBe("Cost up (0)");

    // Inline clear button clears only search while keeping the Cost up filter active.
    const clearInline = container.querySelector<HTMLButtonElement>("button[aria-label='Clear wine search']")!;
    expect(clearInline.className).toContain("min-h-11");
    await act(async () => clearInline.click());
    expect(box()?.value).toBe("");
    expect(document.activeElement).toBe(box());
    expect(wines()).toEqual(["Barolo"]);

    // Clicking the active Cost up chip again toggles back to All.
    await pressChip("Cost up");
    expect(chip("All")?.getAttribute("aria-pressed")).toBe("true");
    expect(wines()).toEqual(["Cuvée Réserve", "Barolo", "Riesling"]);
  });

  it("drops Cost up silently if a refresh removes cost permission, and resets filters across venues and sessions", async () => {
    await show([
      row(1, { onHand: NONE, daysOfSupply: { state: "known", days: 0 }, cost: { state: "no_cost" } }),
      row(2, {
        wineName: "Barolo",
        cost: { state: "compared", latest: point("2400", 1), previous: point("2000", 2), changeMinor: "400", changePercent: "20.0" },
      }),
    ]);

    await pressChip("Cost up");
    expect(wines()).toEqual(["Barolo"]);

    // Refresh returns rows without cost (role lost cost visibility) -> no cost words leak anywhere.
    await press("Refresh");
    await last().answer(200, figures([
      row(1, { onHand: NONE, daysOfSupply: { state: "known", days: 0 } }),
      row(2, { wineName: "Barolo" }),
    ]));
    expect(container.textContent).not.toMatch(/cost|price|currency|USD/i);
    expect(wines()).toEqual(["Wine 1", "Barolo"]);
    expect(chip("All")?.getAttribute("aria-pressed")).toBe("true");

    // If a later refresh restores cost visibility before any user click, Cost up stays reset instead of silently re-activating.
    await press("Refresh");
    await last().answer(200, figures([
      row(1, { onHand: NONE, daysOfSupply: { state: "known", days: 0 }, cost: { state: "no_cost" } }),
      row(2, {
        wineName: "Barolo",
        cost: { state: "compared", latest: point("2400", 1), previous: point("2000", 2), changeMinor: "400", changePercent: "20.0" },
      }),
    ]));
    expect(chip("All")?.getAttribute("aria-pressed")).toBe("true");
    expect(chip("Cost up")?.getAttribute("aria-pressed")).toBe("false");
    expect(wines()).toEqual(["Wine 1", "Barolo"]);

    // Active group filter persists across period change, then resets on venue change.
    await pressChip("None left");
    expect(wines()).toEqual(["Wine 1"]);
    await press("7 days");
    await last().answer(200, figures([row(2, { wineName: "Barolo" }, 7)], { days: 7 }));
    expect(wines()).toEqual([]);
    expect(container.textContent).toContain("No wine matches this filter.");
    await press("Clear filters");
    expect(wines()).toEqual(["Barolo"]);
    expect(document.activeElement).toBe(box());

    // Venue switch starts with a fresh filter even when a filter was active on the previous venue.
    await press("28 days");
    await last().answer(200, figures([
      row(1, { onHand: NONE, daysOfSupply: { state: "known", days: 0 } }),
      row(2, { wineName: "Barolo" }),
    ]));
    await pressChip("None left");
    expect(wines()).toEqual(["Wine 1"]);
    await render({ businessId: BUSINESS, venueId: OTHER_VENUE });
    await last().answer(200, figures([
      row(7, { onHand: NONE, daysOfSupply: { state: "known", days: 0 } }),
      row(8),
    ], { venueId: OTHER_VENUE }));
    expect(chip("All")?.getAttribute("aria-pressed")).toBe("true");
    expect(wines()).toEqual(["Wine 7", "Wine 8"]);

    // Session switch resets active filter.
    await pressChip("None left");
    expect(wines()).toEqual(["Wine 7"]);
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await last().answer(200, figures([
      row(7, { onHand: NONE, daysOfSupply: { state: "known", days: 0 } }),
      row(8),
    ], { venueId: OTHER_VENUE, actorUserId: id(99) }));
    expect(chip("All")?.getAttribute("aria-pressed")).toBe("true");
    expect(wines()).toEqual(["Wine 7", "Wine 8"]);
  });

  it("clears expanded details when a period switch moves a wine out of the active filter, while keeping visible details open", async () => {
    await show([
      row(1, { wineName: "Chianti", onHand: NONE, daysOfSupply: { state: "known", days: 0 } }),
      row(2, { wineName: "Barolo", daysOfSupply: { state: "known", days: 6 } }),
    ]);

    await pressChip("Running down");
    await press("Show details");
    expect(container.querySelector("[aria-expanded='true']")).not.toBeNull();

    // Refresh where Barolo remains visible under Running down -> details stay expanded.
    await press("Refresh");
    await last().answer(200, figures([
      row(1, { wineName: "Chianti", onHand: NONE, daysOfSupply: { state: "known", days: 0 } }),
      row(2, { wineName: "Barolo", daysOfSupply: { state: "known", days: 5 } }),
    ]));
    expect(container.querySelector("[aria-expanded='true']")).not.toBeNull();

    // Switch to 7 days where Barolo had no usage and moves out of Running down -> details close and stay closed when returning to All.
    await press("7 days");
    await last().answer(200, figures([
      row(1, { wineName: "Chianti", onHand: NONE, daysOfSupply: { state: "known", days: 0 } }, 7),
      row(2, { wineName: "Barolo", usageMl: 0, daysOfSupply: { state: "no_usage" } }, 7),
    ], { days: 7 }));
    expect(wines()).toEqual([]);

    await pressChip("All");
    expect(wines()).toEqual(["Chianti", "Barolo"]);
    expect(container.querySelector("[aria-expanded='true']")).toBeNull();
  });
});
