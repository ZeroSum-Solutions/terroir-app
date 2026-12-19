import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import { OverviewPanel } from "./overview-panel";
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

function props(role: TourRole = "owner"): TourPanelProps {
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
const byText = (root: ParentNode, text: string) => buttons(root).find((b) => b.textContent?.includes(text));

describe("tour overview panel", () => {
  it("shows the owner the cellar at cost, at list and the blended margin", async () => {
    const p = props();
    const wines = p.wines;
    const cost = wines.reduce((s, w) => s + w.bottles * w.cost, 0);
    const list = wines.reduce((s, w) => s + w.bottles * w.price, 0);
    const root = await mount(<OverviewPanel {...p} />);
    const text = root.textContent ?? "";
    expect(text).toContain("Sample venue · Owner");
    expect(text).toContain(`$${cost.toLocaleString("en-US")}`);
    expect(text).toContain(`$${list.toLocaleString("en-US")}`);
    expect(text).toContain(`${Math.round(((list - cost) / list) * 100)}%`);
    expect(text).toContain("Gross profit per bottle");
  });

  it("puts wines past their window first and expands the priority list", async () => {
    const root = await mount(<OverviewPanel {...props()} />);
    const list = root.querySelector("#tour-overview-priorities")!;
    expect(list.querySelectorAll("li")).toHaveLength(5);
    expect(list.querySelector("li")?.textContent).toContain("Past its window");
    const toggle = buttons(root).find((b) => b.hasAttribute("aria-expanded"))!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(list.querySelectorAll("li").length).toBeGreaterThan(5);
    await click(toggle);
    expect(list.querySelectorAll("li")).toHaveLength(5);
  });

  it("opens a wine from a priority row and moves between screens from the tiles", async () => {
    const p = props();
    const root = await mount(<OverviewPanel {...p} />);
    await click(root.querySelector("#tour-overview-priorities button")!);
    expect(p.openWine).toHaveBeenCalledTimes(1);
    const nav = root.querySelector("nav")!;
    expect(buttons(nav)).toHaveLength(4);
    for (const b of buttons(nav)) await click(b);
    expect(p.go).toHaveBeenNthCalledWith(1, "cellar");
    expect(p.go).toHaveBeenNthCalledWith(2, "insights");
    expect(p.go).toHaveBeenNthCalledWith(3, "service");
    expect(p.go).toHaveBeenNthCalledWith(4, "count");
    await click(byText(root, "Review low stock")!);
    expect(p.ask).toHaveBeenCalledWith("Which wines are close to running out?");
    expect(p.propose).not.toHaveBeenCalled();
  });

  it("never shows cost or margin to staff", async () => {
    const root = await mount(<OverviewPanel {...props("staff")} />);
    const text = root.textContent ?? "";
    expect(text).not.toContain("at cost");
    expect(text).not.toMatch(/margin/i);
    expect(text).not.toContain("Gross profit");
    expect(text).toContain("Bottles by style");
  });

  it("lists the style mix as text, with each share, count and cost written out", async () => {
    const p = props();
    const root = await mount(<OverviewPanel {...p} />);
    const list = root.querySelector('ul[aria-labelledby="tour-overview-mix"]')!;
    const items = [...list.querySelectorAll<HTMLElement>("li[data-colour]")];
    expect(items.map((item) => item.dataset.colour)).toEqual(["red", "white", "rose", "sparkling"]);
    const reds = p.wines.filter((w) => w.colour === "red").reduce((n, w) => n + w.bottles, 0);
    expect(items[0].textContent).toMatch(new RegExp(`^Red \\d+% · ${reds} btl · \\$[\\d,]+$`));
    // No swatch, bar or dot: the words carry the whole reading.
    for (const item of items) expect(item.querySelectorAll("[style], i, svg")).toHaveLength(0);
  });

  it("uses no pictures", async () => {
    const root = await mount(<OverviewPanel {...props()} />);
    expect(root.querySelector("img")).toBeNull();
  });
});
