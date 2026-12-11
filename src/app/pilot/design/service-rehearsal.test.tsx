import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DesignPreview } from "./design-preview";
import { SAMPLE_SERVICE_BOTTLES } from "./sample-data";
import { PERSONA_STORAGE_KEY, defaultPreference } from "@/domains/personas/preferences";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MotionTestElement(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutDependency: _dependency, animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});

const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previous = environment.IS_REACT_ACT_ENVIRONMENT;
const roots: Root[] = [];
beforeAll(() => { environment.IS_REACT_ACT_ENVIRONMENT = true; });
beforeEach(() => {
  sessionStorage.clear();
  localStorage.setItem(PERSONA_STORAGE_KEY, JSON.stringify(defaultPreference("service")));
  vi.spyOn(window, "matchMedia").mockImplementation((media) => ({
    media, matches: false, onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
  }));
});
afterAll(() => { environment.IS_REACT_ACT_ENVIRONMENT = previous; });
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.innerHTML = "";
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(<DesignPreview />));
  return container;
}

function button(container: ParentNode, text: string) {
  const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === text);
  if (!found) throw new Error(`Missing button: ${text}`);
  return found;
}
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function choose(select: HTMLSelectElement, value: string) {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("exact-bottle service rehearsal", () => {
  it("shows two sample physical IDs of one wine and requires an explicit selection", async () => {
    expect(SAMPLE_SERVICE_BOTTLES).toHaveLength(2);
    expect(SAMPLE_SERVICE_BOTTLES[0].bottle.bottleId).not.toBe(SAMPLE_SERVICE_BOTTLES[1].bottle.bottleId);
    expect(SAMPLE_SERVICE_BOTTLES[0].bottle.wineId).toBe(SAMPLE_SERVICE_BOTTLES[1].bottle.wineId);
    const container = await mount();
    await click(button(container, "Open sample service"));
    const panel = container.querySelector<HTMLElement>('[aria-label="Sample service rehearsal"]')!;
    expect(panel).not.toBeNull();
    expect(panel.textContent).toContain("Current visit only");
    expect(panel.textContent).toContain("No stock changed");
    expect(button(panel, "Sample bottle A").getAttribute("aria-pressed")).toBe("false");
    expect(button(panel, "Sample bottle B").getAttribute("aria-pressed")).toBe("false");
    expect(panel.textContent).toContain("Select a physical bottle");
  });

  it("previews open and pour on one selected bottle without changing the other", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const container = await mount();
    await click(button(container, "Open sample service"));
    const panel = container.querySelector<HTMLElement>('[aria-label="Sample service rehearsal"]')!;
    await click(button(panel, "Sample bottle A"));
    expect(panel.textContent).toContain("Status: sealed");
    expect(panel.textContent).toContain("Remaining: 750 ml");
    expect(panel.textContent).toContain("Version: 0");
    await choose(panel.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!, "open");
    await click(button(panel, "Preview action"));
    expect(panel.textContent).toContain("Status: open");
    expect(panel.textContent).toContain("Version: 1");
    await choose(panel.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!, "pour");
    await type(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!, "125");
    await click(button(panel, "Preview action"));
    expect(panel.textContent).toContain("Remaining: 625 ml");
    expect(panel.textContent).toContain("Version: 2");
    await click(button(panel, "Sample bottle B"));
    expect(panel.textContent).toContain("Remaining: 200 ml");
    expect(panel.textContent).toContain("Version: 0");
    expect(localStorage.length).toBe(1);
    expect(localStorage.key(0)).toBe(PERSONA_STORAGE_KEY);
    expect(sessionStorage.length).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(["", "0", "-1", "1.5", "201"])("refuses invalid or insufficient pour %s without changing the sample", async (amount) => {
    const container = await mount();
    await click(button(container, "Open sample service"));
    const panel = container.querySelector<HTMLElement>('[aria-label="Sample service rehearsal"]')!;
    await click(button(panel, "Sample bottle B"));
    await choose(panel.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!, "pour");
    await type(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!, amount);
    await click(button(panel, "Preview action"));
    expect(panel.textContent).toContain("Refused");
    expect(panel.textContent).toContain("Remaining: 200 ml");
    expect(panel.textContent).toContain("Version: 0");
    expect(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!.value).toBe(amount);
  });

  it.each(["0x10", "1e2"])("refuses non-decimal amount text %s and retains the attempted input", async (amount) => {
    const container = await mount();
    await click(button(container, "Open sample service"));
    const panel = container.querySelector<HTMLElement>('[aria-label="Sample service rehearsal"]')!;
    await click(button(panel, "Sample bottle B"));
    await choose(panel.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!, "pour");
    await type(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!, amount);
    await click(button(panel, "Preview action"));
    expect(panel.textContent).toContain("Refused");
    expect(panel.textContent).toContain("Remaining: 200 ml");
    expect(panel.textContent).toContain("Version: 0");
    expect(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!.value).toBe(amount);
  });

  it("refuses an oversized pasted amount and preserves the last bounded attempt", async () => {
    const container = await mount();
    await click(button(container, "Open sample service"));
    const panel = container.querySelector<HTMLElement>('[aria-label="Sample service rehearsal"]')!;
    await click(button(panel, "Sample bottle B"));
    await choose(panel.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!, "pour");
    const amount = panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!;
    await type(amount, "125");
    await type(amount, "12345678901");
    expect(amount.value).toBe("125");
    expect(amount.maxLength).toBe(10);
    expect(panel.querySelector('[role="status"]')?.textContent).toContain("Refused");
    expect(panel.textContent).toContain("Remaining: 200 ml");
  });

  it("refuses wrong status and non-empty close, then permits explicit waste and close", async () => {
    const container = await mount();
    await click(button(container, "Open sample service"));
    const panel = container.querySelector<HTMLElement>('[aria-label="Sample service rehearsal"]')!;
    await click(button(panel, "Sample bottle A"));
    await choose(panel.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!, "pour");
    await type(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!, "10");
    await click(button(panel, "Preview action"));
    expect(panel.textContent).toContain("Refused");
    expect(panel.textContent).toContain("Status: sealed");
    await click(button(panel, "Discard current attempt"));
    await click(button(panel, "Sample bottle B"));
    await choose(panel.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!, "close");
    await click(button(panel, "Preview action"));
    expect(panel.textContent).toContain("Refused");
    await choose(panel.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!, "waste");
    await type(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!, "200");
    await type(panel.querySelector<HTMLInputElement>('[aria-label="Waste reason"]')!, "Spoiled sample");
    await click(button(panel, "Preview action"));
    expect(panel.textContent).toContain("Remaining: 0 ml");
    await choose(panel.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!, "close");
    await click(button(panel, "Preview action"));
    expect(panel.textContent).toContain("Status: closed");
    expect(panel.textContent).toContain("Version: 2");
  });

  it("retains bottle-bound attempts across a bottle change and a mode change, with explicit cancellation", async () => {
    const container = await mount();
    await click(button(container, "Open sample service"));
    const panel = container.querySelector<HTMLElement>('[aria-label="Sample service rehearsal"]')!;
    await click(button(panel, "Sample bottle A"));
    await choose(panel.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!, "pour");
    await type(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!, "125");
    await click(button(panel, "Sample bottle B"));
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    await click(button(document, "Cancel"));
    expect(button(panel, "Sample bottle A").getAttribute("aria-pressed")).toBe("true");
    expect(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!.value).toBe("125");
    await click(button(panel, "Sample bottle B"));
    await click(button(document, "Retain attempt"));
    expect(button(panel, "Sample bottle B").getAttribute("aria-pressed")).toBe("true");
    await choose(panel.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!, "pour");
    await type(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!, "175");
    await click(container.querySelector<HTMLInputElement>('input[value="collector"]')!);
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    await click(button(document, "Retain attempt"));
    expect(container.textContent).toContain("The collection");
    await click(button(panel, "Sample bottle A"));
    expect(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!.value).toBe("125");
    await click(button(panel, "Sample bottle B"));
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!.value).toBe("175");
    expect(localStorage.length).toBe(1);
    expect(localStorage.getItem(PERSONA_STORAGE_KEY)).not.toContain("125");
  });

  it("discards only the selected bottle's unreviewed attempt before continuing", async () => {
    const container = await mount();
    await click(button(container, "Open sample service"));
    const panel = container.querySelector<HTMLElement>('[aria-label="Sample service rehearsal"]')!;
    await click(button(panel, "Sample bottle A"));
    await choose(panel.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!, "pour");
    await type(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!, "125");
    await click(button(panel, "Sample bottle B"));
    await click(button(document, "Retain attempt"));
    await choose(panel.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!, "pour");
    await type(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!, "175");
    await click(button(panel, "Sample bottle A"));
    await click(button(document, "Discard attempt"));
    expect(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!.value).toBe("125");
    await click(button(panel, "Sample bottle B"));
    expect(panel.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')?.value).toBe("");
    expect(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')).toBeNull();
    expect(panel.textContent).toContain("Retained sample attempt for Sample bottle A");
  });

  it("allows a retained attempt to close the island and change views without another resolution", async () => {
    const container = await mount();
    const trigger = button(container, "Open sample service");
    await click(trigger);
    const panel = container.querySelector<HTMLElement>('[aria-label="Sample service rehearsal"]')!;
    await click(button(panel, "Sample bottle A"));
    await choose(panel.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!, "pour");
    await type(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!, "125");
    await click(button(panel, "Sample bottle B"));
    await click(button(document, "Retain attempt"));
    await click(button(panel, "Sample bottle A"));
    expect(button(container, "Restart onboarding").disabled).toBe(false);
    await click(container.querySelector<HTMLInputElement>('input[value="collector"]')!);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).toContain("The collection");
    await click(container.querySelector<HTMLButtonElement>('[aria-label="Close action panel"]')!);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(container.textContent).not.toContain("Your draft stays here");
  });

  it("retains a dirty attempt directly after Escape or close is blocked, then closes the island", async () => {
    const container = await mount();
    const trigger = button(container, "Open sample service");
    await click(trigger);
    const panel = container.querySelector<HTMLElement>('[aria-label="Sample service rehearsal"]')!;
    await click(button(panel, "Sample bottle B"));
    await choose(panel.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!, "pour");
    const input = panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!;
    await type(input, "125");
    input.focus();
    await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await click(container.querySelector<HTMLButtonElement>('[aria-label="Close action panel"]')!);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(input.value).toBe("125");
    await click(button(panel, "Retain current attempt"));
    expect(panel.textContent).toContain("Retained sample attempt for Sample bottle B");
    await click(container.querySelector<HTMLButtonElement>('[aria-label="Close action panel"]')!);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("discards a dirty attempt directly without starting a transition", async () => {
    const container = await mount();
    const trigger = button(container, "Open sample service");
    await click(trigger);
    const panel = container.querySelector<HTMLElement>('[aria-label="Sample service rehearsal"]')!;
    await click(button(panel, "Sample bottle B"));
    await choose(panel.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!, "pour");
    await type(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!, "125");
    await click(button(panel, "Discard current attempt"));
    expect(panel.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!.value).toBe("");
    expect(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')).toBeNull();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await click(container.querySelector<HTMLButtonElement>('[aria-label="Close action panel"]')!);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("clears amount and reason whenever the selected action changes", async () => {
    const container = await mount();
    await click(button(container, "Open sample service"));
    const panel = container.querySelector<HTMLElement>('[aria-label="Sample service rehearsal"]')!;
    await click(button(panel, "Sample bottle B"));
    const action = panel.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!;
    await choose(action, "waste");
    await type(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!, "200");
    await type(panel.querySelector<HTMLInputElement>('[aria-label="Waste reason"]')!, "Old reason");
    await choose(action, "pour");
    expect(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!.value).toBe("");
    await choose(action, "waste");
    expect(panel.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!.value).toBe("");
    expect(panel.querySelector<HTMLInputElement>('[aria-label="Waste reason"]')!.value).toBe("");
    await click(button(panel, "Preview action"));
    expect(panel.textContent).toContain("Refused");
    expect(panel.textContent).toContain("Remaining: 200 ml");
  });
});
