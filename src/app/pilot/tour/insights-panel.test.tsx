import { createElement, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import { InsightsPanel } from "./insights-panel";
import { sampleCellar } from "./sample-cellar";
import type { TourPanelProps, TourRole, TourWine } from "./types";

vi.mock("motion/react", () => ({
  motion: {
    button: function MotionButton(props: Record<string, unknown>) {
      const { children, whileTap: _tap, transition: _transition, ...dom } = props;
      return createElement("button", dom, children as ReactNode);
    },
  },
}));

beforeEach(() => {
  vi.spyOn(window, "matchMedia").mockImplementation((media) => ({
    media, matches: false, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
  }));
});
afterEach(async () => {
  await cleanup();
  vi.restoreAllMocks();
});

function props(role: TourRole = "collector"): TourPanelProps {
  return {
    wines: sampleCellar(2026),
    role,
    currentYear: 2026,
    openWine: vi.fn(),
    go: vi.fn(),
    ask: vi.fn(),
    propose: vi.fn(),
  };
}

const buttons = (root: ParentNode) => [...root.querySelectorAll<HTMLButtonElement>("button")];
const byText = (root: ParentNode, text: string) => buttons(root).find((b) => b.textContent?.trim() === text);
const group = (root: ParentNode, label: string) => {
  const id = [...root.querySelectorAll("span")].find((s) => s.textContent === label)!.id;
  return root.querySelector<HTMLElement>(`[role="group"][aria-labelledby="${id}"]`)!;
};
const rows = (root: ParentNode) => buttons(root).filter((b) => b.getAttribute("aria-controls") === "tour-insights-drill");
const drill = (root: ParentNode) => root.querySelector<HTMLElement>("#tour-insights-drill")!;

describe("tour insights panel", () => {
  it("groups by window, marks the current year in a table and reads each row in text", async () => {
    const root = await mount(<InsightsPanel {...props()} />);
    expect(rows(root).map((r) => r.textContent)).toEqual([
      expect.stringContaining("Past the window"),
      expect.stringContaining("Last call"),
      expect.stringContaining("In the window"),
      expect.stringContaining("Still waiting"),
    ]);
    const table = root.querySelector("table")!;
    expect(table.querySelector("caption")?.textContent).toMatch(/^Sealed bottles inside the drinking window each year/);
    expect([...table.querySelectorAll("thead th")].map((th) => th.textContent)).toEqual(["Year", "Past the window", "Whole cellar"]);
    const now = [...table.querySelectorAll('tbody th[scope="row"]')].filter((th) => th.textContent?.includes("Now"));
    expect(now).toHaveLength(1);
    expect(now[0].textContent).toBe("2026Now");
    // Every cell carries its number as text; the tint behind it is a second cue only.
    for (const cell of table.querySelectorAll("td")) expect(cell.textContent).toMatch(/^\d+$/);
    expect(rows(root)[0].textContent).toMatch(/Drinkable from \d{4} to \d{4}, most in \d{4}/);
    expect(rows(root)[0].getAttribute("aria-pressed")).toBe("true");
  });

  it("switches the grouping and opens the drilldown for a picked row", async () => {
    const p = props();
    const root = await mount(<InsightsPanel {...p} />);
    const region = byText(group(root, "Group by"), "Region")!;
    await click(region);
    expect(region.getAttribute("aria-pressed")).toBe("true");
    const provence = rows(root).find((r) => r.textContent?.includes("Provence"))!;
    await click(provence);
    expect(provence.getAttribute("aria-pressed")).toBe("true");
    expect(drill(root).querySelector("h2")?.textContent).toBe("Provence");
    expect([...root.querySelectorAll("thead th")][1].textContent).toBe("Provence");
    const wine = buttons(drill(root)).find((b) => b.textContent?.includes("Pexalune"))!;
    await click(wine);
    expect(p.openWine).toHaveBeenCalledWith("C2");
  });

  it("lets a collector drink the first wine to close, ask and open the cellar", async () => {
    const p = props();
    const root = await mount(<InsightsPanel {...p} />);
    const last = rows(root).find((r) => r.textContent?.includes("Last call"))!;
    await click(last);
    await click(byText(drill(root), "Drink the first to close")!);
    const first = p.wines.filter((w) => w.until === 2026 && w.bottles > 0).sort((a, b) => a.id.localeCompare(b.id))[0];
    expect(p.propose).toHaveBeenCalledWith(first.id, "drink", 1);
    await click(byText(drill(root), "Ask what to eat with it")!);
    expect(p.ask).toHaveBeenCalledWith(expect.stringMatching(/^What food suits the /));
    await click(byText(drill(root), "Open the cellar")!);
    expect(p.go).toHaveBeenCalledWith("cellar");
  });

  it("shows the collector what was paid and switches the table to value", async () => {
    const p = props();
    const root = await mount(<InsightsPanel {...p} />);
    const paid = p.wines.reduce((s, w) => s + w.bottles * w.cost, 0);
    expect(root.textContent).toContain("Paid");
    expect(root.textContent).toContain(`$${paid.toLocaleString("en-US")}`);
    const value = byText(group(root, "Measure"), "Value")!;
    await click(value);
    expect(value.getAttribute("aria-pressed")).toBe("true");
    const table = root.querySelector("table")!;
    expect(table.querySelector("caption")?.textContent).toMatch(/^Sealed value inside the drinking window each year/);
    for (const cell of table.querySelectorAll("td")) expect(cell.textContent).toMatch(/^\$[\d,]+$/);
  });

  it("hides value shading, cost and margin from staff and offers no drink action", async () => {
    const root = await mount(<InsightsPanel {...props("staff")} />);
    const text = root.textContent ?? "";
    expect(text).not.toContain("Measure");
    expect(text).not.toContain("$");
    expect(text).not.toMatch(/margin|paid/i);
    expect(byText(root, "Drink the first to close")).toBeUndefined();
  });

  it("gives an owner the margin at list but no drink action", async () => {
    const root = await mount(<InsightsPanel {...props("owner")} />);
    expect(root.textContent).toContain("Margin at list");
    expect(root.textContent).toContain("Value at list price");
    expect(byText(root, "Drink the first to close")).toBeUndefined();
  });

  it("says when there is nothing to read", async () => {
    const root = await mount(<InsightsPanel {...props()} wines={[]} />);
    expect(root.textContent).toContain("There are no wines to read yet.");
  });

  describe("the shown group across a reorder", () => {
    /** The panel inside a shell that can change stock from outside, as a confirmed change does. */
    function Shell() {
      const [wines, setWines] = useState<TourWine[]>(() => sampleCellar(2026));
      return (
        <>
          <button type="button" data-testid="reorder" onClick={() => setWines((items) => items.map((w) => (w.id === "A2" ? { ...w, bottles: 8 } : w)))}>
            Change stock
          </button>
          <InsightsPanel {...props("collector")} wines={wines} />
        </>
      );
    }
    const title = (root: ParentNode) => root.querySelector("#tour-insights-drill-title")!.textContent;
    const order = (root: ParentNode) => rows(root).map((r) => r.textContent ?? "");
    const change = (root: ParentNode) => click(root.querySelector('[data-testid="reorder"]')!);

    it("keeps the first group it showed when no group was chosen", async () => {
      const root = await mount(<Shell />);
      await click(byText(group(root, "Group by"), "Grape")!);
      expect(title(root)).toBe("Alvarinho");
      const before = order(root);
      await change(root);
      expect(order(root)).not.toEqual(before);
      expect(order(root)[0]).toContain("Grenache");
      expect(title(root)).toBe("Alvarinho");
      expect(root.querySelectorAll("[aria-live], [role=status], [role=alert], [role=log]")).toHaveLength(0);
    });

    it("keeps a group the reader chose", async () => {
      const root = await mount(<Shell />);
      await click(byText(group(root, "Group by"), "Grape")!);
      await click(rows(root).find((r) => r.textContent?.includes("Malbec"))!);
      expect(title(root)).toBe("Malbec");
      await change(root);
      expect(order(root)[0]).toContain("Grenache");
      expect(title(root)).toBe("Malbec");
    });

    it("falls back to the first group only when the shown one is gone", async () => {
      const root = await mount(<Shell />);
      expect(title(root)).toBe("Past the window");
      const gone = await mount(<InsightsPanel {...props()} wines={sampleCellar(2026).filter((w) => w.until >= 2026)} />);
      expect(title(gone)).toBe("Last call");
    });
  });
});
