import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionIsland } from "./action-island";
import { CellarExplorer, SAMPLE_SHELVES } from "./cellar-explorer";
import { PersonaOnboarding } from "./persona-onboarding";
import { ModeSwitch } from "./mode-switch";
import { motionTransition } from "./motion";
import { SAMPLE_WINES } from "@/app/pilot/design/sample-data";
import { DesignPreview } from "@/app/pilot/design/design-preview";
import { PERSONA_STORAGE_KEY, defaultPreference } from "@/domains/personas/preferences";

const reducedMotion = vi.hoisted(() => ({ value: false }));
const layoutMotion = vi.hoisted(() => ({ complete: null as (() => void) | null, afterRender: [] as (() => void)[] }));
vi.mock("motion/react", () => {
  const element = (tag: string) => function MotionTestElement(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutDependency: _dependency, layoutId, animate: _animate, transition: _transition, whileTap: _tap, onLayoutAnimationComplete, ...dom } = props;
    if (tag === "section" && typeof onLayoutAnimationComplete === "function") layoutMotion.complete = onLayoutAnimationComplete as () => void;
    return createElement(tag, { ...dom, ...(typeof layoutId === "string" ? { "data-layout-id": layoutId } : {}) }, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") },
    frame: { postRender: (callback: () => void) => { layoutMotion.afterRender.push(callback); } } };
});

const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previous = environment.IS_REACT_ACT_ENVIRONMENT;
const roots: Root[] = [];
beforeAll(() => { environment.IS_REACT_ACT_ENVIRONMENT = true; });
beforeEach(() => {
  layoutMotion.complete = null; layoutMotion.afterRender = [];
  vi.spyOn(window, "matchMedia").mockImplementation((media) => ({
    media, matches: reducedMotion.value, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
  }));
});
afterAll(() => { environment.IS_REACT_ACT_ENVIRONMENT = previous; });
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.innerHTML = "";
  localStorage.clear();
  reducedMotion.value = false;
  vi.restoreAllMocks();
});

async function mount(node: ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(node));
  return { container, root };
}

function button(container: ParentNode, text: string) {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.includes(text))!;
}
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("fluid component interactions", () => {
  it("keeps current keyboard focus visible after the final island layout render without refocusing", async () => {
    const { container } = await mount(<ActionIsland label="Open history" title="Bottle history"><details><summary>First newly revealed event</summary></details></ActionIsland>);
    const trigger = button(container, "Open history");
    await act(async () => trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await click(trigger);
    const summary = container.querySelector("summary")!;
    summary.focus();
    const focus = vi.spyOn(summary, "focus");
    vi.spyOn(summary, "matches").mockImplementation(selector => selector === ":focus-visible");
    let top = 100;
    vi.spyOn(summary, "getBoundingClientRect").mockImplementation(() => new DOMRect(75, top, 170, 70));
    const scroll = vi.fn(); summary.scrollIntoView = scroll;
    layoutMotion.complete?.();
    expect(scroll).not.toHaveBeenCalled();
    // The final projection places the already-focused native summary offscreen.
    top = window.innerHeight + 1700;
    await act(async () => { for (const callback of layoutMotion.afterRender.splice(0)) callback(); });
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ behavior: "instant", block: "center", inline: "nearest" });
    expect(document.activeElement).toBe(summary);
    expect(focus).not.toHaveBeenCalled();
    expect(container.querySelector('[data-motion="spring"]')).not.toBeNull();
  });

  it("does not scroll a pointer-focused native input even when it matches focus-visible after keyboard intent", async () => {
    const { container } = await mount(<ActionIsland label="Open history" title="Bottle history"><input aria-label="Amount" /></ActionIsland>);
    const trigger = button(container, "Open history");
    await act(async () => trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await click(trigger);
    const input = container.querySelector("input")!;
    vi.spyOn(input, "matches").mockImplementation(selector => selector === ":focus-visible");
    vi.spyOn(input, "getBoundingClientRect").mockReturnValue(new DOMRect(75, window.innerHeight + 1700, 170, 70));
    const scroll = vi.fn(); input.scrollIntoView = scroll;
    layoutMotion.complete?.();
    await act(async () => input.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    input.focus();
    expect(input.matches(":focus-visible")).toBe(true);
    await act(async () => { for (const callback of layoutMotion.afterRender.splice(0)) callback(); });
    expect(scroll).not.toHaveBeenCalled(); expect(document.activeElement).toBe(input);
  });

  it.each(["visible", "departed", "closed", "unmounted"])("does not scroll %s focus when island layout completes", async condition => {
    const { container, root } = await mount(<ActionIsland label="Open history" title="Bottle history"><details><summary>Event details</summary></details></ActionIsland>);
    const trigger = button(container, "Open history");
    await act(async () => trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await click(trigger);
    const summary = container.querySelector("summary")!; summary.focus();
    vi.spyOn(summary, "matches").mockImplementation(selector => selector === ":focus-visible");
    vi.spyOn(summary, "getBoundingClientRect").mockReturnValue(new DOMRect(75, condition === "visible" ? 100 : window.innerHeight + 1700, 170, 70));
    const scroll = vi.fn(); summary.scrollIntoView = scroll;
    layoutMotion.complete?.();
    if (condition === "departed") { const outside = document.createElement("button"); document.body.append(outside); outside.focus(); }
    if (condition === "closed") await click(container.querySelector<HTMLButtonElement>('[aria-label="Close action panel"]')!);
    if (condition === "unmounted") { await act(async () => root.unmount()); roots.splice(roots.indexOf(root), 1); }
    const focused = document.activeElement;
    await act(async () => { for (const callback of layoutMotion.afterRender.splice(0)) callback(); });
    expect(scroll).not.toHaveBeenCalled(); expect(document.activeElement).toBe(focused);
  });

  it("moves one shared continuity marker from the collapsed trigger into the expanded heading", async () => {
    const { container } = await mount(<ActionIsland label="Open sample" title="Sample operation">Body</ActionIsland>);
    const trigger = button(container, "Open sample");
    const collapsedMarker = trigger.querySelector('[data-continuity-marker]');
    const layoutId = collapsedMarker?.getAttribute("data-layout-id");
    expect(layoutId).toBeTruthy();
    expect(container.querySelectorAll('[data-continuity-marker]')).toHaveLength(1);

    await click(trigger);
    const expandedMarker = container.querySelector('h3 [data-continuity-marker]');
    expect(expandedMarker?.getAttribute("data-layout-id")).toBe(layoutId);
    expect(trigger.querySelector('[data-continuity-marker]')).toBeNull();
    expect(container.querySelectorAll('[data-continuity-marker]')).toHaveLength(1);
  });

  it("omits shared-element travel for the continuity marker in reduced motion", async () => {
    reducedMotion.value = true;
    const { container } = await mount(<ActionIsland label="Open sample" title="Sample operation">Body</ActionIsland>);
    const trigger = button(container, "Open sample");
    expect(trigger.querySelector('[data-continuity-marker]')).not.toBeNull();
    expect(trigger.querySelector('[data-layout-id]')).toBeNull();

    await click(trigger);
    expect(container.querySelector('h3 [data-continuity-marker]')).not.toBeNull();
    expect(container.querySelector('h3 [data-layout-id]')).toBeNull();
  });

  it("opens as a named disclosure, focuses the heading and returns focus on Escape", async () => {
    const { container } = await mount(<ActionIsland label="Open sample" title="Sample operation"><p>Example</p></ActionIsland>);
    const trigger = button(container, "Open sample");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await click(trigger);
    expect(container.querySelector('[role="region"]')?.getAttribute("aria-labelledby")).toBe(container.querySelector("h3")?.id);
    expect(document.activeElement).toBe(container.querySelector("h3"));
    await act(async () => container.querySelector("h3")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(container.querySelector('[role="region"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("Escape and the close button preserve a dirty operation instead of dismissing it", async () => {
    const { container } = await mount(<ActionIsland label="Open sample" title="Draft" dirty><input aria-label="Draft amount" defaultValue="150" /></ActionIsland>);
    await click(button(container, "Open sample"));
    const input = container.querySelector<HTMLInputElement>("input")!;
    input.focus();
    await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(container.querySelector('[role="region"]')).not.toBeNull();
    expect(input.value).toBe("150");
    expect(document.activeElement).toBe(input);
    expect(container.textContent).toContain("Your draft stays here");
    await click(container.querySelector<HTMLButtonElement>('[aria-label="Close action panel"]')!);
    expect(container.querySelector<HTMLInputElement>("input")?.value).toBe("150");
  });

  it("removes springs and supplies a flat accessible cellar in reduced-motion mode", async () => {
    reducedMotion.value = true;
    const { container } = await mount(<><ActionIsland label="Open" title="Example">Body</ActionIsland><CellarExplorer shelves={SAMPLE_SHELVES} wines={SAMPLE_WINES} onSelect={vi.fn()} /></>);
    expect(container.querySelector('[data-motion="none"]')).not.toBeNull();
    expect(container.querySelector(".is-2d")).not.toBeNull();
    expect(container.querySelector(".is-3d")).toBeNull();
    expect(motionTransition(true)).toEqual({ duration: 0 });
    expect(motionTransition(false).type).toBe("spring");
  });

  it("leaves Escape to a child that already handled it", async () => {
    const { container } = await mount(
      <ActionIsland label="Open" title="Operation">
        <input aria-label="Child action" onKeyDown={(event) => event.preventDefault()} />
      </ActionIsland>,
    );
    await click(button(container, "Open"));
    await act(async () => container.querySelector("input")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ));
    expect(container.querySelector('[role="region"]')).not.toBeNull();
    expect(button(container, "Open").getAttribute("aria-expanded")).toBe("true");
  });

  it("uses recovery-specific copy and clears the warning before the next draft", async () => {
    const message = "Outcome uncertain. Check the receipt before retrying.";
    const render = (dirty: boolean) => (
      <ActionIsland label="Open" title="Operation" dirty={dirty} blockedMessage={message}>Body</ActionIsland>
    );
    const { container, root } = await mount(render(true));
    await click(button(container, "Open"));
    await click(container.querySelector<HTMLButtonElement>('[aria-label="Close action panel"]')!);
    expect(container.querySelector('[role="status"]')?.textContent).toBe(message);
    await act(async () => root.render(render(false)));
    await act(async () => root.render(render(true)));
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelector('[role="region"]')).not.toBeNull();
  });

  it("lets keyboard users inspect a slot and switch between the same 3D/2D records", async () => {
    const select = vi.fn(() => true);
    const { container } = await mount(<CellarExplorer shelves={SAMPLE_SHELVES} wines={SAMPLE_WINES} onSelect={select} />);
    const slot = container.querySelector<HTMLButtonElement>('[aria-label^="Shelf A, slot 1:"]')!;
    slot.focus();
    await click(slot);
    expect(select).toHaveBeenCalledWith(SAMPLE_WINES[0]);
    expect(slot.getAttribute("aria-pressed")).toBe("true");
    await click(button(container, "Use 2D"));
    expect(container.querySelectorAll(".terroir-cellar-slot")).toHaveLength(12);
    expect(container.querySelector('[aria-label^="Shelf A, slot 1:"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector('[role="status"]')?.textContent).toContain("A1");
  });

  it("keeps the mode selection a native keyboard choice and blocks it while disabled", async () => {
    const change = vi.fn();
    const { container, root } = await mount(<ModeSwitch value="service" onChange={change} />);
    await click(container.querySelector<HTMLInputElement>('input[value="collector"]')!);
    expect(change).toHaveBeenCalledWith("collector");
    await act(async () => root.render(<ModeSwitch value="service" onChange={change} disabled />));
    expect(container.querySelector("fieldset")?.disabled).toBe(true);
  });

  it("requires an explicit onboarding choice, preserves Back choices, and focuses each step", async () => {
    const complete = vi.fn();
    const { container } = await mount(<PersonaOnboarding onComplete={complete} />);
    expect(button(container, "Continue").disabled).toBe(true);
    await click(container.querySelector<HTMLInputElement>('input[value="collector"]')!);
    await click(button(container, "Continue"));
    expect(document.activeElement).toBe(container.querySelector("h2"));
    expect(button(container, "Continue").disabled).toBe(true);
    await click(container.querySelector<HTMLInputElement>('input[value="cellar"]')!);
    await click(button(container, "Back"));
    expect(container.querySelector<HTMLInputElement>('input[value="collector"]')?.checked).toBe(true);
    expect(document.activeElement).toBe(container.querySelector("h2"));
    await click(button(container, "Continue"));
    expect(container.querySelector<HTMLInputElement>('input[value="cellar"]')?.checked).toBe(true);
    await click(button(container, "Continue"));
    await click(button(container, "Open my preview"));
    expect(complete).toHaveBeenCalledWith({ version: 1, mode: "collector", goal: "cellar" });
  });

  it("offers only the experiences it is given, and starts without a choice when the saved one isn't among them", async () => {
    const { container } = await mount(<PersonaOnboarding modes={["service", "discovery"]} initial={{ version: 1, mode: "collector", goal: "browse" }} onComplete={vi.fn()} />);
    expect([...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map((input) => input.value)).toEqual(["service", "discovery"]);
    expect(container.querySelector("input:checked")).toBeNull();
    expect(button(container, "Continue").disabled).toBe(true);
  });

  it("opens onboarding on a first visit and rejects invalid saved role claims", async () => {
    localStorage.setItem(PERSONA_STORAGE_KEY, JSON.stringify({ ...defaultPreference("service"), serviceRole: "admin" }));
    const { container } = await mount(<DesignPreview />);
    expect(container.textContent).toContain("What brings you here?");
    expect(container.querySelectorAll('input[type="radio"]:checked')).toHaveLength(1); // Header mode only; onboarding has no implicit answer.
    expect(button(container, "Continue").disabled).toBe(true);
  });

  it("restores a valid view without onboarding and resolves a physical-bottle attempt before mode switch", async () => {
    localStorage.setItem(PERSONA_STORAGE_KEY, JSON.stringify(defaultPreference("service")));
    const { container } = await mount(<DesignPreview />);
    expect(container.textContent).not.toContain("What brings you here?");
    await click(button(container, "Open sample service"));
    await click(button(container, "Sample bottle A"));
    const action = container.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!;
    await act(async () => { action.value = "pour"; action.dispatchEvent(new Event("change", { bubbles: true })); });
    const input = container.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!;
    await type(input, "150");
    await click(container.querySelector<HTMLInputElement>('input[value="collector"]')!);
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    await click(button(container, "Retain attempt"));
    expect(container.textContent).toContain("The collection");
    expect(container.textContent).toContain("Retained sample attempt for Sample bottle A: pour · 150 ml");
    expect(JSON.parse(localStorage.getItem(PERSONA_STORAGE_KEY)!)).toEqual({ version: 1, mode: "collector", goal: "browse" });
  });

  it("keeps cellar wine selection separate from physical-bottle selection", async () => {
    localStorage.setItem(PERSONA_STORAGE_KEY, JSON.stringify({ version: 1, mode: "collector", goal: "cellar" }));
    const { container } = await mount(<DesignPreview />);
    const cellar = container.querySelector<HTMLElement>('[aria-label="Sample cellar explorer"]')!;
    const first = cellar.querySelector<HTMLButtonElement>('[aria-label^="Shelf A, slot 1:"]')!;
    const second = cellar.querySelector<HTMLButtonElement>('[aria-label^="Shelf A, slot 3:"]')!;
    await click(first);
    await click(button(container, "Open sample service"));
    await click(button(container, "Sample bottle A"));
    await click(second);
    expect(first.getAttribute("aria-pressed")).toBe("false");
    expect(second.getAttribute("aria-pressed")).toBe("true");
    expect(cellar.querySelector('[role="status"]')!.textContent).toContain(SAMPLE_WINES[1].name);
    expect(button(container, "Sample bottle A").getAttribute("aria-pressed")).toBe("true");
  });

  it("preserves a physical-bottle attempt when Escape cancels the dialog and keeps the island open", async () => {
    localStorage.setItem(PERSONA_STORAGE_KEY, JSON.stringify(defaultPreference("service")));
    const { container } = await mount(<DesignPreview />);
    await click(button(container, "Open sample service"));
    await click(button(container, "Sample bottle A"));
    const action = container.querySelector<HTMLSelectElement>('[aria-label="Sample action"]')!;
    await act(async () => { action.value = "pour"; action.dispatchEvent(new Event("change", { bubbles: true })); });
    const input = container.querySelector<HTMLInputElement>('[aria-label="Amount in ml"]')!;
    await type(input, "125");
    input.focus();
    await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(container.querySelector('[role="region"]')).not.toBeNull();
    expect(input.value).toBe("125");
    await click(container.querySelector<HTMLInputElement>('input[value="collector"]')!);
    await act(async () => container.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(input.value).toBe("125");
    expect(container.textContent).not.toContain("The collection");
  });
});
