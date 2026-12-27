import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CollectionGate } from "./collection-gate";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

const heard = vi.fn();
const keep = (event: Event) => { heard((event as CustomEvent).detail); event.preventDefault(); };
const roots: Root[] = [];
beforeEach(() => { (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; heard.mockReset(); window.addEventListener("terroir:workspace-navigation", keep); });
afterEach(async () => { window.removeEventListener("terroir:workspace-navigation", keep); for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; });

describe("the way home from a refused collection", () => {
  it("asks before leaving, and leaves a new-tab click alone", async () => {
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container); roots.push(root);
    await act(async () => root.render(<CollectionGate block="denied" retained={false} refresh={() => undefined} />));
    const link = container.querySelector("a[href='/pilot']")!;
    const press = (init: MouseEventInit = {}) => { const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init }); link.dispatchEvent(event); return event; };
    expect(press({ metaKey: true }).defaultPrevented).toBe(false);
    expect(heard).not.toHaveBeenCalled();
    expect(press().defaultPrevented).toBe(true);
    expect(heard).toHaveBeenCalledExactlyOnceWith({ destination: "/pilot" });
  });
});
