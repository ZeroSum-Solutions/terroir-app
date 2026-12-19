import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import { InsightsPanel } from "./insights-panel";
import { sampleCellar } from "./sample-cellar";
import type { TourPanelProps, TourRole } from "./types";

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
  it("groups by window, marks the current year and reads each row in text", async () => {
    const root = await mount(<InsightsPanel {...props()} />);
    expect(rows(root).map((r) => r.textContent)).toEqual([
      expect.stringContaining("Past the window"),
      expect.stringContaining("Last call"),
      expect.stringContaining("In the window"),
      expect.stringContaining("Still waiting"),
    ]);
    const now = root.querySelectorAll(".tour-heat-cell[data-now]");
    expect(now).toHaveLength(4);
    for (const cell of now) expect(cell.getAttribute("data-year")).toBe("2026");
    expect(rows(root)[0].textContent).toMatch(/Drinkable from \d{4} to \d{4}, most in \d{4}/);
    expect(rows(root)[0].getAttribute("aria-pressed")).toBe("true");
  });

  it("switches the grouping and opens the drilldown for a picked row", async () => {
    const p = props();
    const root = await mount(<InsightsPanel {...p} />);
    const region = byText(group(root, "Group by"), "Region")!;
    await click(region);
    expect(region.getAttribute("aria-pressed")).toBe("true");
    const burgundy = rows(root).find((r) => r.textContent?.includes("Burgundy"))!;
    await click(burgundy);
    expect(burgundy.getAttribute("aria-pressed")).toBe("true");
    expect(drill(root).querySelector("h2")?.textContent).toBe("Burgundy");
    const wine = buttons(drill(root)).find((b) => b.textContent?.includes("Valley Floor Pinot"))!;
    await click(wine);
    expect(p.openWine).toHaveBeenCalledWith("B06");
  });

  it("lets a collector drink the first wine to close, ask and open the cellar", async () => {
    const p = props();
    const root = await mount(<InsightsPanel {...p} />);
    const last = rows(root).find((r) => r.textContent?.includes("Last call"))!;
    await click(last);
    await click(byText(drill(root), "Drink the first to close")!);
    const first = p.wines.filter((w) => w.until === 2026 && w.bottles > 0).sort((a, b) => a.id.localeCompare(b.id))[0];
    expect(p.propose).toHaveBeenCalledWith(first.id, "drink", 1);
    await click(byText(drill(root), "Ask about the first wine")!);
    expect(p.ask).toHaveBeenCalledWith(expect.stringMatching(/^Tell me about the /));
    await click(byText(drill(root), "Open the cellar")!);
    expect(p.go).toHaveBeenCalledWith("cellar");
  });

  it("shows the collector what was paid and changes the shade to value", async () => {
    const p = props();
    const root = await mount(<InsightsPanel {...p} />);
    const paid = p.wines.reduce((s, w) => s + w.bottles * w.cost, 0);
    expect(root.textContent).toContain("Paid");
    expect(root.textContent).toContain(`$${paid.toLocaleString("en-US")}`);
    const value = byText(group(root, "Shade by"), "Value")!;
    await click(value);
    expect(value.getAttribute("aria-pressed")).toBe("true");
    expect(root.textContent).toContain("More value");
  });

  it("hides value shading, cost and margin from staff and offers no drink action", async () => {
    const root = await mount(<InsightsPanel {...props("staff")} />);
    const text = root.textContent ?? "";
    expect(text).not.toContain("Shade by");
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
});
