import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionIsland } from "./action-island";
import { PersonaOnboarding } from "./persona-onboarding";
import { motionTransition } from "./motion";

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

  it("removes springs in reduced-motion mode", async () => {
    reducedMotion.value = true;
    const { container } = await mount(<ActionIsland label="Open" title="Example">Body</ActionIsland>);
    expect(container.querySelector('[data-motion="none"]')).not.toBeNull();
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

  it("finishes onboarding with one tap, and changes nothing before it", async () => {
    const complete = vi.fn();
    const { container } = await mount(<PersonaOnboarding onComplete={complete} />);
    // A page that just opened keeps its own focus: a ring around the title reads as a fault.
    expect(document.activeElement).toBe(document.body);
    // Tailwind moves with the `translate` property, which `transform: none` does not stop.
    for (const row of container.querySelectorAll("button")) expect(row.className).not.toMatch(/(^|\s)hover:-?translate/u);
    expect(complete).not.toHaveBeenCalled();
    await click(container.querySelector<HTMLButtonElement>('[data-mode="collector"]')!);
    expect(complete).toHaveBeenCalledExactlyOnceWith({ version: 1, mode: "collector", goal: "browse" });
  });

  it("lets someone who also counts choose counting, and marks that choice alone", async () => {
    const complete = vi.fn();
    const { container, root } = await mount(<PersonaOnboarding modes={["service", "discovery"]} counting onComplete={complete} />);
    await click(container.querySelector<HTMLButtonElement>('[data-mode="count"]')!);
    const counting = { version: 1, mode: "service", goal: "reconcile", serviceRole: "server" } as const;
    expect(complete).toHaveBeenCalledExactlyOnceWith(counting);
    await act(async () => root.render(<PersonaOnboarding modes={["service", "discovery"]} counting arrived initial={counting} onComplete={complete} />));
    expect([...container.querySelectorAll("[aria-current]")].map((item) => (item as HTMLElement).dataset.mode)).toEqual(["count"]);
    expect(document.activeElement?.tagName).toBe("H1");
  });

  it("offers only the experiences it is given, and marks the saved one without losing its details", async () => {
    const complete = vi.fn();
    const saved = { version: 1, mode: "service", goal: "pour", serviceRole: "sommelier" } as const;
    const { container } = await mount(<PersonaOnboarding modes={["service", "discovery"]} initial={saved} onComplete={complete} />);
    expect([...container.querySelectorAll("button")].map((item) => item.dataset.mode)).toEqual(["service", "discovery"]);
    expect(container.querySelector("[aria-current]")?.textContent).toContain("Now");
    await click(container.querySelector<HTMLButtonElement>('[data-mode="service"]')!);
    expect(complete).toHaveBeenCalledWith(saved);
  });
});
