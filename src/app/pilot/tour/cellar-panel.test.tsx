import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import { CellarPanel, drinkFirst } from "./cellar-panel";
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

const YEAR = 2026;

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

function props(role: TourRole): TourPanelProps {
  return {
    wines: sampleCellar(YEAR),
    role,
    currentYear: YEAR,
    openWine: vi.fn(),
    go: vi.fn(),
    ask: vi.fn(),
    propose: vi.fn(),
  };
}

const rows = (container: ParentNode) => [...container.querySelectorAll('ul[aria-label="Wines"] > li')];
const button = (container: ParentNode, text: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.includes(text))!;
const filter = (container: ParentNode, label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('[role="group"] button')].find((item) =>
    item.textContent?.startsWith(label))!;

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function choose(select: HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("CellarPanel", () => {
  it("features the ready wine that closes soonest for a collector", async () => {
    const p = props("collector");
    const pick = drinkFirst(p.wines, YEAR)!;
    expect(pick.id).toBe("A01");
    const container = await mount(<CellarPanel {...p} />);
    const feature = container.querySelector('section[aria-labelledby]')!;
    expect(feature.textContent).toContain("Drink first");
    expect(feature.textContent).toContain(pick.name);
    expect(feature.textContent).toContain("Best by year end");
    expect(container.querySelector("img")).toBeNull();

    await click(button(feature, "Drink one"));
    expect(p.propose).toHaveBeenCalledWith("A01", "drink", 1);
    await click(button(feature, "Details"));
    expect(p.openWine).toHaveBeenCalledWith("A01");
  });

  it("never features a wine outside its window or without sealed stock", () => {
    const wines = sampleCellar(YEAR).map((wine) => (wine.id === "A01" ? { ...wine, bottles: 0 } : wine));
    expect(drinkFirst(wines, YEAR)?.id).toBe("A05");
    const none = sampleCellar(YEAR).map((wine) => ({ ...wine, from: YEAR + 1 }));
    expect(drinkFirst(none, YEAR)).toBeUndefined();
  });

  it("narrows the collector ledger with window filters", async () => {
    const container = await mount(<CellarPanel {...props("collector")} />);
    expect(rows(container)).toHaveLength(18);
    const hold = filter(container, "Hold");
    expect(hold.textContent).toContain("3");
    await click(hold);
    expect(hold.getAttribute("aria-pressed")).toBe("true");
    expect(filter(container, "All").getAttribute("aria-pressed")).toBe("false");
    expect(rows(container)).toHaveLength(3);
    expect(container.querySelector('[role="status"]')!.textContent).toContain("3 wines");
    await click(filter(container, "Past window"));
    expect(rows(container).map((row) => row.textContent)).toEqual([
      expect.stringContaining("Old Terrace Red"),
      expect.stringContaining("River Bend Primitivo"),
    ]);
  });

  it("folds accents and case in a labelled search", async () => {
    const container = await mount(<CellarPanel {...props("collector")} />);
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    const label = container.querySelector(`label[for="${input.id}"]`);
    expect(label?.textContent).toBe("Search the cellar");
    await type(input, "ROSÉ");
    expect(rows(container)).toHaveLength(2);
    await type(input, "bin c0");
    expect(rows(container)).toHaveLength(6);
  });

  it("offers a way back from an empty result", async () => {
    const container = await mount(<CellarPanel {...props("owner")} />);
    await type(container.querySelector<HTMLInputElement>('input[type="search"]')!, "nothing like this");
    expect(rows(container)).toHaveLength(0);
    expect(container.textContent).toContain("No wines match this selection.");
    await click(button(container, "Show all wines"));
    expect(rows(container)).toHaveLength(18);
  });

  it("sorts with a native select", async () => {
    const container = await mount(<CellarPanel {...props("manager")} />);
    const select = container.querySelector<HTMLSelectElement>("select")!;
    expect(container.querySelector(`label[for="${select.id}"]`)?.textContent).toBe("Sort by");
    expect(rows(container)[0].textContent).toContain("Hillside Red");
    await choose(select, "fewest");
    expect(rows(container)[0].textContent).toContain("Sandstone Riesling");
    await choose(select, "most");
    expect(rows(container)[0].textContent).toContain("Slate Shore Verdejo");
  });

  it("gives venue roles stock filters and opens a wine from its row", async () => {
    const p = props("manager");
    const container = await mount(<CellarPanel {...p} />);
    expect(container.textContent).not.toContain("Drink first");
    await click(filter(container, "Low stock"));
    expect(rows(container)).toHaveLength(4);
    expect(container.textContent).toContain("Open only");
    await click(filter(container, "By the glass"));
    expect(rows(container)).toHaveLength(11);
    await click(filter(container, "Open"));
    expect(rows(container)).toHaveLength(6);
    await click(rows(container)[0].querySelector("button")!);
    expect(p.openWine).toHaveBeenCalledWith("A01");
    await click(button(container, "Count stock"));
    expect(p.go).toHaveBeenCalledWith("count");
  });

  it("sends staff to service and never shows them cost", async () => {
    const p = props("staff");
    const container = await mount(<CellarPanel {...p} />);
    expect(button(container, "Count stock")).toBeUndefined();
    await click(button(container, "Service"));
    expect(p.go).toHaveBeenCalledWith("service");
    expect(container.textContent).toContain("$20 a glass");
    expect(container.textContent).not.toMatch(/cost/i);
  });
});
