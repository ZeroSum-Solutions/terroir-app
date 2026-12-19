import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import { answer, LIMIT, samples, SCREEN_LABEL } from "./answers";
import { AskPanel } from "./ask-panel";
import { sampleCellar } from "./sample-cellar";
import type { AskPanelProps } from "./types";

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

const YEAR = 2026;

function props(overrides: Partial<AskPanelProps> = {}): AskPanelProps {
  return {
    wines: sampleCellar(YEAR),
    role: "owner",
    currentYear: YEAR,
    openWine: vi.fn(),
    go: vi.fn(),
    ask: vi.fn(),
    propose: vi.fn(),
    query: "",
    remember: vi.fn(),
    ...overrides,
  };
}

const buttons = (root: ParentNode) => [...root.querySelectorAll<HTMLButtonElement>("button")];
const button = (root: ParentNode, text: string) => buttons(root).find((b) => b.textContent?.trim().startsWith(text));
const cards = (root: ParentNode) => [...root.querySelectorAll('ul[aria-label="Wines in this answer"] > li')];

async function submit(container: HTMLElement, value: string) {
  const input = container.querySelector<HTMLInputElement>('form[role="search"] input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const form = container.querySelector<HTMLFormElement>('form[role="search"]')!;
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

describe("AskPanel", () => {
  it("labels the search input and offers the role's suggested questions", async () => {
    const p = props();
    const container = await mount(<AskPanel {...p} />);
    const input = container.querySelector<HTMLInputElement>('form[role="search"] input')!;
    expect(container.querySelector(`label[for="${input.id}"]`)?.textContent).toBe("Ask about the wines");
    expect(button(container, "Ask")?.disabled).toBe(true);
    const ideas = samples("owner", p.wines, YEAR);
    for (const idea of ideas) expect(button(container, idea)).toBeDefined();
    expect(container.querySelector("[data-answer]")?.textContent).toBe("");
  });

  it("answers a submitted question, remembers it and links to the next screen", async () => {
    const p = props();
    const container = await mount(<AskPanel {...p} />);
    const query = "What is running low?";
    await submit(container, query);
    const expected = answer(query, p.wines, "owner", YEAR);
    expect(p.remember).toHaveBeenCalledWith(query);
    expect(container.querySelector("[aria-live], [role=status], [role=alert], [role=log]")).toBeNull();
    expect(container.querySelector("[data-answer]")!.textContent).toContain(expected.lead);
    expect(cards(container)).toHaveLength(Math.min(LIMIT, expected.wines.length));
    expect(expected.next).toBeDefined();
    await click(button(container, SCREEN_LABEL[expected.next!])!);
    expect(p.go).toHaveBeenCalledWith(expected.next);
  });

  it("shows the answer for a query passed on mount without remembering it again", async () => {
    const p = props({ query: "Where is bin B2?" });
    const container = await mount(<AskPanel {...p} />);
    const expected = answer("Where is bin B2?", p.wines, "owner", YEAR);
    expect(container.querySelector("[data-answer]")?.textContent).toContain(expected.lead);
    expect(cards(container)).toHaveLength(1);
    expect(p.remember).not.toHaveBeenCalled();
    await click(button(cards(container)[0], "Details")!);
    expect(p.openWine).toHaveBeenCalledWith("B2");
  });

  it("runs a suggested question when it is chosen", async () => {
    const p = props({ role: "manager" });
    const container = await mount(<AskPanel {...p} />);
    const idea = samples("manager", p.wines, YEAR)[3];
    await click(button(container, idea)!);
    expect(p.remember).toHaveBeenCalledWith(idea);
    expect(container.querySelector("[data-answer]")?.textContent).toContain(
      answer(idea, p.wines, "manager", YEAR).lead,
    );
    expect(button(container, idea)?.getAttribute("aria-current")).toBe("true");
  });

  it("lets a collector log a bottle that is ready to drink", async () => {
    const p = props({ role: "collector", query: "What is ready to drink now?" });
    const container = await mount(<AskPanel {...p} />);
    const first = cards(container)[0];
    const expected = answer("What is ready to drink now?", p.wines, "collector", YEAR).wines[0];
    await click(button(first, "Drink one")!);
    expect(p.propose).toHaveBeenCalledWith(expected.id, "drink", 1);
    expect(button(first, "Open a bottle")).toBeUndefined();
  });

  it("lets a venue role open a by-the-glass bottle with none open", async () => {
    const p = props({ role: "manager", query: "Where is bin A4?" });
    const container = await mount(<AskPanel {...p} />);
    await click(button(cards(container)[0], "Open a bottle")!);
    expect(p.propose).toHaveBeenCalledWith("A4", "open", 1);
  });

  it("keeps cost away from staff", async () => {
    const container = await mount(<AskPanel {...props({ role: "staff", query: "What is the stock worth at cost?" })} />);
    expect(container.querySelector("[data-answer]")?.textContent).toContain("The staff view leaves cost out.");
    expect(cards(container)).toHaveLength(0);
    expect(container.textContent).not.toMatch(/at cost,|paid/);
  });
});
