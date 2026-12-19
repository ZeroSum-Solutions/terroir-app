import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import { sampleCellar } from "./sample-cellar";
import { ServicePanel } from "./service-panel";
import type { ServicePanelProps, TourWine } from "./types";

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

function props(overrides: Partial<ServicePanelProps> = {}): ServicePanelProps {
  return {
    wines: sampleCellar(2026),
    role: "manager",
    currentYear: 2026,
    openWine: vi.fn(),
    go: vi.fn(),
    ask: vi.fn(),
    propose: vi.fn(),
    size: 125,
    setSize: vi.fn(),
    ...overrides,
  };
}

const buttons = (root: ParentNode) => [...root.querySelectorAll<HTMLButtonElement>("button")];
const button = (root: ParentNode, text: string) => buttons(root).find((b) => b.textContent?.trim().startsWith(text))!;
const card = (root: ParentNode, bin: string) =>
  [...root.querySelectorAll("li")].find((li) => li.textContent?.includes(`bin ${bin}`))!;

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("ServicePanel", () => {
  it("lists only wines poured by the glass and summarises open bottles and full pours", async () => {
    const p = props();
    const container = await mount(<ServicePanel {...p} />);
    const byGlass = p.wines.filter((w) => w.glass > 0);
    expect(container.querySelectorAll("li")).toHaveLength(byGlass.length);
    const open = byGlass.filter((w) => w.remaining > 0);
    const pours = open.reduce((n, w) => n + Math.floor(w.remaining / 125), 0);
    expect(container.textContent).toContain(`${open.length} open bottles`);
    expect(container.textContent).toContain(`${pours} full pours of 125 ml available`);
  });

  it("marks the chosen pour size and asks for a new one", async () => {
    const p = props();
    const container = await mount(<ServicePanel {...p} />);
    const group = container.querySelector('[role="group"][aria-label="Pour size"]')!;
    const sizes = buttons(group);
    expect(sizes.map((b) => b.textContent)).toEqual(["75 ml", "125 ml", "150 ml"]);
    expect(sizes.map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"]);
    await click(sizes[2]);
    expect(p.setSize).toHaveBeenCalledWith(150);
  });

  it("pours the chosen size, finishes the bottle and opens details", async () => {
    const p = props();
    const container = await mount(<ServicePanel {...p} />);
    const a2 = card(container, "A2");
    const meter = a2.querySelector('[role="meter"]')!;
    expect(meter.getAttribute("aria-valuenow")).toBe("520");
    expect(meter.getAttribute("aria-valuetext")).toBe("520 ml left");
    await click(button(a2, "Pour 125 ml"));
    expect(p.propose).toHaveBeenLastCalledWith("A2", "pour", 125);
    await click(button(a2, "Finish"));
    expect(p.propose).toHaveBeenLastCalledWith("A2", "pour", 520);
    await click(button(a2, "Details"));
    expect(p.openWine).toHaveBeenCalledWith("A2");
  });

  it("disables a pour larger than what is left and says why", async () => {
    const wines: TourWine[] = sampleCellar(2026).map((w) => (w.id === "A2" ? { ...w, remaining: 100 } : w));
    const p = props({ wines });
    const container = await mount(<ServicePanel {...p} />);
    const a2 = card(container, "A2");
    const pour = button(a2, "Pour 125 ml");
    expect(pour.disabled).toBe(true);
    const reason = a2.querySelector(`#${CSS.escape(pour.getAttribute("aria-describedby")!)}`);
    expect(reason?.textContent).toContain("Only 100 ml left");
    await click(button(a2, "Finish"));
    expect(p.propose).toHaveBeenCalledWith("A2", "pour", 100);
  });

  it("offers to open a sealed bottle when none is open", async () => {
    const p = props();
    const container = await mount(<ServicePanel {...p} />);
    const a4 = card(container, "A4");
    expect(button(a4, "Pour")).toBeUndefined();
    expect(button(a4, "Finish")).toBeUndefined();
    await click(button(a4, "Open a bottle"));
    expect(p.propose).toHaveBeenCalledWith("A4", "open", 1);
  });

  it("narrows the list with the labelled search and clears it", async () => {
    const container = await mount(<ServicePanel {...props()} />);
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(container.querySelector(`label[for="${input.id}"]`)?.textContent).toBe("Search wines by the glass");
    await type(input, "riesling");
    expect(container.querySelectorAll("li")).toHaveLength(1);
    expect(container.textContent).toContain("1 wine by the glass");
    expect(container.querySelector("[aria-live], [role=status], [role=alert], [role=log]")).toBeNull();
    await type(input, "nothing like this");
    expect(container.textContent).toContain("No matching wines by the glass.");
    await click(button(container, "Show all wines"));
    expect(container.querySelectorAll("li").length).toBeGreaterThan(1);
  });

  it("never shows cost to staff but does to managers", async () => {
    const staff = await mount(<ServicePanel {...props({ role: "staff" })} />);
    expect(staff.textContent?.toLowerCase()).not.toContain("cost");
    expect(card(staff, "A2").textContent).toContain("$9 a glass");
    await cleanup();
    const manager = await mount(<ServicePanel {...props({ role: "manager" })} />);
    expect(card(manager, "A2").textContent).toContain("cost $11");
  });

  it("sends the cellar button to the cellar screen", async () => {
    const p = props();
    const container = await mount(<ServicePanel {...p} />);
    await click(button(container, "Cellar"));
    expect(p.go).toHaveBeenCalledWith("cellar");
  });
});
