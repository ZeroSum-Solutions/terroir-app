import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import { AtlasPanel } from "./atlas-panel";
import { sampleCellar } from "./sample-cellar";
import type { StockAction, TourRole } from "./types";

vi.mock("motion/react", () => {
  const element = (tag: string) =>
    function MotionTestElement(props: Record<string, unknown>) {
      const { children, initial: _i, animate: _a, transition: _t, whileTap: _w, layout: _l, ...dom } = props;
      return createElement(tag, dom, children as ReactNode);
    };
  return { motion: { button: element("button"), div: element("div"), span: element("span") } };
});

const YEAR = 2026;
const wines = sampleCellar(YEAR);
const wine = (id: string) => wines.find((item) => item.id === id)!;

async function render(role: TourRole = "collector") {
  const calls = {
    propose: vi.fn<(id: string, action: StockAction, amount: number) => void>(),
    openWine: vi.fn<(id: string) => void>(),
    ask: vi.fn<(query?: string) => void>(),
  };
  const container = await mount(
    <AtlasPanel wines={wines} role={role} currentYear={YEAR} go={() => {}} {...calls} />,
  );
  return { container, calls };
}

const cell = (container: ParentNode, bin: string) =>
  container.querySelector<HTMLButtonElement>(`[role="gridcell"] button[aria-label^="Bin ${bin},"]`)!;
const byText = (container: ParentNode, text: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.includes(text));
const detail = (container: ParentNode) => container.querySelector("article")!;

async function key(target: HTMLElement, name: string) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  });
}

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

describe("AtlasPanel", () => {
  it("lays out a three by six rack with a named cell per bin", async () => {
    const { container } = await render();
    expect(container.querySelectorAll('[role="grid"] [role="row"]')).toHaveLength(3);
    expect(container.querySelectorAll('[role="gridcell"]')).toHaveLength(18);
    const a01 = wine("A01");
    expect(cell(container, "A01").getAttribute("aria-label")).toBe(
      `Bin A01, ${a01.name} ${a01.vintage}, red, ${a01.bottles} bottles`,
    );
    expect(cell(container, "A01").tabIndex).toBe(0);
    expect(cell(container, "A02").tabIndex).toBe(-1);
    // Colour is never shown by colour alone: each filled cell carries a text code.
    expect(cell(container, "A02").textContent).toContain("Wht");
  });

  it("moves the selection with arrow keys, Home and End using a roving tab stop", async () => {
    const { container } = await render();
    await key(cell(container, "A01"), "ArrowRight");
    expect(cell(container, "A02").tabIndex).toBe(0);
    expect(document.activeElement).toBe(cell(container, "A02"));
    expect(cell(container, "A02").parentElement!.getAttribute("aria-selected")).toBe("true");
    expect(detail(container).textContent).toContain(wine("A02").name);

    await key(cell(container, "A02"), "End");
    expect(document.activeElement).toBe(cell(container, "A06"));
    await key(cell(container, "A06"), "ArrowDown");
    expect(document.activeElement).toBe(cell(container, "B06"));
    await key(cell(container, "B06"), "Home");
    expect(document.activeElement).toBe(cell(container, "B01"));
    expect(cell(container, "A01").tabIndex).toBe(-1);
  });

  it("filters by country, jumping to the first matching bin and marking the rest", async () => {
    const { container } = await render();
    const italy = wines.filter((item) => item.country === "Italy");
    const bottles = italy.reduce((sum, item) => sum + item.bottles, 0);
    const chip = byText(container, "Italy")!;
    expect(chip.getAttribute("aria-pressed")).toBe("false");
    await click(chip);
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    expect(container.textContent).toContain(`${bottles} bottles from Italy`);
    expect(cell(container, "A04").tabIndex).toBe(0);
    expect(cell(container, "A01").getAttribute("aria-label")).toContain("not from Italy");
    expect(cell(container, "A04").getAttribute("aria-label")).not.toContain("not from");

    await click(byText(container, "All countries")!);
    expect(cell(container, "A01").getAttribute("aria-label")).not.toContain("not from");
  });

  it("marks bins outside the country without fading their text, and keeps every bin 44px wide", async () => {
    const { container } = await render();
    await click(byText(container, "Italy")!);
    const outside = cell(container, "A01");
    expect(outside.dataset.dim).toBeDefined();
    expect(outside.className).not.toMatch(/opacity/);
    expect(outside.className).toContain("border-dashed");
    for (const node of outside.querySelectorAll("span")) {
      if (node.textContent) expect(node.className).not.toMatch(/opacity/);
    }
    for (const row of container.querySelectorAll('[role="row"]')) {
      expect(row.className).toContain("minmax(2.75rem,1fr)");
    }
    expect(outside.className).toContain("min-w-11");
  });

  it("lets a collector see paid and value and drink one bottle", async () => {
    const { container, calls } = await render("collector");
    const a01 = wine("A01");
    expect(detail(container).textContent).toContain("Paid");
    expect(detail(container).textContent).toContain(`$${a01.cost}`);
    expect(detail(container).textContent).toContain(`$${a01.price}`);
    await click(byText(container, "Drink one")!);
    expect(calls.propose).toHaveBeenCalledWith("A01", "drink", 1);
    await click(byText(container, "Open details")!);
    expect(calls.openWine).toHaveBeenCalledWith("A01");
    await click(byText(container, "Ask")!);
    expect(calls.ask).toHaveBeenCalledWith(expect.stringContaining(a01.name));
  });

  it("shows venue roles cost, list and glass without a drink action", async () => {
    const { container } = await render("owner");
    const text = detail(container).textContent;
    expect(text).toContain("Cost");
    expect(text).toContain("List");
    expect(text).toContain("Glass");
    expect(byText(container, "Drink one")).toBeUndefined();
  });

  it("never shows staff any money", async () => {
    const { container } = await render("staff");
    for (const id of ["A01", "B06", "C05"]) {
      await click(cell(container, id));
      const text = detail(container).textContent ?? "";
      expect(text).not.toContain("$");
      expect(text).not.toMatch(/Cost|Paid|Value|List/);
    }
    expect(byText(container, "Drink one")).toBeUndefined();
  });
});
