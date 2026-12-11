import { act } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionIsland } from "./action-island";
import { CellarExplorer, SAMPLE_SHELVES } from "./cellar-explorer";
import { PressButton } from "./press-button";
import { SAMPLE_WINES } from "@/app/pilot/design/sample-data";

const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previous = environment.IS_REACT_ACT_ENVIRONMENT;
let root: Root | undefined;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = "";
  environment.IS_REACT_ACT_ENVIRONMENT = previous;
  vi.restoreAllMocks();
});

function mediaPreference(initial: boolean) {
  let matches = initial;
  type Listener = EventListenerOrEventListenerObject | ((event: MediaQueryListEvent) => void);
  const listeners = new Set<Listener>();
  const preference: MediaQueryList = {
    media: "(prefers-reduced-motion: reduce)", get matches() { return matches; }, onchange: null,
    addEventListener: (_type: string, listener: Listener | null) => { if (listener) listeners.add(listener); },
    removeEventListener: (_type: string, listener: Listener | null) => { if (listener) listeners.delete(listener); },
    addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
  };
  vi.spyOn(window, "matchMedia").mockReturnValue(preference);
  return {
    async change(value: boolean) {
      matches = value;
      await act(async () => {
        for (const listener of listeners) {
          const event = Object.assign(new Event("change"), { matches, media: preference.media }) as MediaQueryListEvent;
          if (typeof listener === "function") listener(event);
          else listener.handleEvent(event);
        }
      });
    },
    listeners,
  };
}

describe("reduced motion SSR and hydration", () => {
  it("hydrates real motion primitives without mismatches, then tracks live media changes without losing cellar selection", async () => {
    environment.IS_REACT_ACT_ENVIRONMENT = true;
    const preference = mediaPreference(true);
    const recoverable = vi.fn();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const select = vi.fn(() => true);
    const tree = <><PressButton>Sample action</PressButton><ActionIsland label="Open sample" title="Sample detail">Sample content</ActionIsland><CellarExplorer shelves={SAMPLE_SHELVES} wines={SAMPLE_WINES} onSelect={select} /></>;
    const container = document.createElement("div");
    container.innerHTML = renderToString(tree);
    document.body.append(container);
    expect(container.querySelector('[data-motion="spring"]')).not.toBeNull();
    expect(container.querySelector(".is-3d")).not.toBeNull();

    await act(async () => { root = hydrateRoot(container, tree, { onRecoverableError: recoverable }); });
    expect(recoverable).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    expect(container.querySelector('[data-motion="spring"]')).toBeNull();
    expect(container.querySelectorAll('[data-motion="none"]')).toHaveLength(3);
    expect(container.querySelector(".is-3d")).toBeNull();
    expect(container.querySelectorAll(".terroir-cellar-slot")).toHaveLength(12);
    expect(container.querySelector('input[type="range"]')).toBeNull();

    const slot = container.querySelector<HTMLButtonElement>('[aria-label^="Shelf A, slot 1:"]')!;
    await act(async () => slot.click());
    expect(select).toHaveBeenCalledWith(SAMPLE_WINES[0]);
    expect(slot.getAttribute("aria-pressed")).toBe("true");
    await preference.change(false);
    expect(container.querySelector(".is-3d")).not.toBeNull();
    expect(container.querySelectorAll('input[type="range"]')).toHaveLength(2);
    expect(container.querySelector('[data-motion="none"]')).toBeNull();
    expect(container.querySelector('[aria-label^="Shelf A, slot 1:"]')?.getAttribute("aria-pressed")).toBe("true");
    await preference.change(true);
    expect(container.querySelector(".is-2d")).not.toBeNull();
    expect(container.querySelectorAll(".terroir-cellar-slot")).toHaveLength(12);
    expect(container.querySelector('[role="status"]')?.textContent).toContain("A1");
    expect(recoverable).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    await act(async () => root!.unmount());
    root = undefined;
    expect(preference.listeners.size).toBe(0);
  });
});
