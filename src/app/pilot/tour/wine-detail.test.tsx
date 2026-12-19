import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import { sampleCellar } from "./sample-cellar";
import type { TourRole, WineDetailProps } from "./types";
import { WineDetail, moneyFacts, primaryAction, relatedPicks } from "./wine-detail";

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

function props(role: TourRole, id: string, size = 125): WineDetailProps {
  const wines = sampleCellar(YEAR);
  return {
    wines,
    wine: wines.find((wine) => wine.id === id)!,
    role,
    size,
    currentYear: YEAR,
    openWine: vi.fn(),
    go: vi.fn(),
    ask: vi.fn(),
    propose: vi.fn(),
  };
}

const button = (container: ParentNode, text: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.includes(text))!;
const facts = (container: ParentNode) =>
  [...container.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]);

describe("WineDetail", () => {
  it("lets a collector drink one and shows paid and value, no list or cost", async () => {
    const p = props("collector", "A5");
    const container = await mount(<WineDetail {...p} />);
    expect(container.querySelector("h2")?.textContent).toBe("Fennomar");
    expect(container.querySelector("img")).toBeNull();
    expect(facts(container)).toEqual(expect.arrayContaining([["Paid", "$14"], ["Value", "$42"], ["Bin", "A5"]]));
    expect(facts(container).map(([label]) => label)).not.toContain("Cost");
    expect(container.textContent).toContain("Marlborough, New Zealand");
    expect(container.textContent).toContain("From 2025 to 2026. This year is 2026.");
    expect(container.textContent).toContain("Final year to drink it");
    await click(button(container, "Drink one"));
    expect(p.propose).toHaveBeenCalledWith("A5", "drink", 1);
  });

  it("pours the chosen size for staff and never shows them cost", async () => {
    const p = props("staff", "A2", 150);
    const container = await mount(<WineDetail {...p} />);
    const labels = facts(container).map(([label]) => label);
    expect(labels).toEqual(expect.arrayContaining(["List", "Glass", "Open"]));
    expect(labels).not.toContain("Cost");
    expect(labels).not.toContain("Paid");
    expect(container.textContent).not.toContain("$11");
    await click(button(container, "Pour 150 ml"));
    expect(p.propose).toHaveBeenCalledWith("A2", "pour", 150);
  });

  it("opens a bottle for a manager when none is open", async () => {
    const p = props("manager", "A4");
    const container = await mount(<WineDetail {...p} />);
    expect(facts(container)).toEqual(expect.arrayContaining([["Cost", "$19"], ["List", "$52"], ["Glass", "$13"]]));
    await click(button(container, "Open a bottle"));
    expect(p.propose).toHaveBeenCalledWith("A4", "open", 1);
  });

  it("serves a whole bottle of a wine that is not poured by the glass", async () => {
    for (const role of ["owner", "manager", "staff"] as const) {
      const p = props(role, "A1");
      const container = await mount(<WineDetail {...p} />);
      expect(facts(container).map(([label]) => label)).not.toContain("Glass");
      expect(button(container, "Open a bottle")).toBeUndefined();
      const serve = button(container, "Serve a bottle");
      expect(serve.disabled).toBe(false);
      const hint = container.querySelector(`#${CSS.escape(serve.getAttribute("aria-describedby")!)}`);
      expect(hint?.textContent).toBe("Available by the bottle only");
      await click(serve);
      expect(p.propose).toHaveBeenCalledWith("A1", "drink", 1);
      await cleanup();
    }
    const gone = { ...props("owner", "A1").wine, bottles: 0 };
    expect(primaryAction(gone, "owner", 150)).toEqual({
      label: "Serve a bottle", action: "drink", amount: 1, disabled: true, hint: "No bottles left",
    });
  });

  it("disables the action and explains why when nothing can be done", async () => {
    const p = props("collector", "B5");
    const container = await mount(<WineDetail {...p} />);
    const drink = button(container, "Drink one");
    expect(drink.disabled).toBe(true);
    const hint = container.querySelector(`#${CSS.escape(drink.getAttribute("aria-describedby")!)}`);
    expect(hint?.textContent).toBe("No sealed bottles left");

    const wine = { ...p.wine, remaining: 0 };
    expect(primaryAction(wine, "owner", 125)).toMatchObject({ action: "open", disabled: true });
    expect(primaryAction({ ...p.wine, remaining: 200 }, "owner", 250)).toMatchObject({ action: "pour", amount: 200, label: "Pour the last 200 ml" });
    expect(primaryAction(p.wine, "owner", 250)).toMatchObject({ action: "pour", amount: 250, label: "Pour 250 ml" });
  });

  it("asks about the wine and opens related picks", async () => {
    const p = props("owner", "A2");
    const container = await mount(<WineDetail {...p} />);
    await click(button(container, "Ask what to eat with it"));
    expect(p.ask).toHaveBeenCalledWith("What food suits the Tamquill 2024?");

    const picks = [...container.querySelectorAll('section[aria-labelledby$="-picks"] button')];
    expect(picks.length).toBeGreaterThan(0);
    expect(picks.length).toBeLessThanOrEqual(3);
    await click(picks[0]);
    const opened = vi.mocked(p.openWine).mock.calls[0][0];
    const other = p.wines.find((wine) => wine.id === opened)!;
    expect(opened).not.toBe("A2");
    expect(other.colour === p.wine.colour || other.region === p.wine.region).toBe(true);
  });

  it("keeps related picks to shared colour or region", () => {
    const wines = sampleCellar(YEAR);
    for (const wine of wines) {
      const picks = relatedPicks(wines, wine, YEAR);
      expect(picks.length).toBeLessThanOrEqual(3);
      for (const pick of picks) {
        expect(pick.id).not.toBe(wine.id);
        expect(pick.colour === wine.colour || pick.region === wine.region).toBe(true);
      }
    }
  });

  it("maps money by role", () => {
    const wine = sampleCellar(YEAR).find((item) => item.glass > 0)!;
    expect(moneyFacts(wine, "staff").map(([label]) => label)).toEqual(["List", "Glass"]);
    expect(moneyFacts(wine, "collector").map(([label]) => label)).toEqual(["Paid", "Value"]);
    expect(moneyFacts(wine, "owner").map(([label]) => label)).toEqual(["Cost", "List", "Glass"]);
  });
});
