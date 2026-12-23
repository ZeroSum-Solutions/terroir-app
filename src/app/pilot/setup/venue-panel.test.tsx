import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SETUP_VENUE_LIMIT } from "@/domains/setup/onboarding-contract";
import { AddVenueForm } from "./venue-panel";

const roots: Root[] = [];
beforeEach(() => { (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });
function type(element: Element | null, value: string) {
  const input = element as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
const navigationHeld = (destination = "/pilot/count") => { const event = new CustomEvent("terroir:workspace-navigation", { cancelable: true, detail: { destination } }); window.dispatchEvent(event); return event.defaultPrevented; };
const unloadHeld = () => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };

describe("adding a venue when another tab adds the last one", () => {
  it("shows what was typed and holds the page until it is discarded", async () => {
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container); roots.push(root);
    const form = (venueCount: number) => <AddVenueForm account="a" businessId="b" venueCount={venueCount} cleared={0} onAdded={() => undefined} />;
    await act(async () => root.render(form(SETUP_VENUE_LIMIT - 1)));
    await act(async () => type(container.querySelector("input"), "Terrace"));
    expect(navigationHeld()).toBe(true);
    await act(async () => root.render(form(SETUP_VENUE_LIMIT)));
    expect(container.querySelector("input")).toBeNull();
    expect(container.textContent).toContain("the most allowed here");
    expect(container.textContent).toContain("Terrace");
    let held = false;
    await act(async () => { held = navigationHeld(); });
    expect(held).toBe(true);
    expect(unloadHeld()).toBe(true);
    expect(container.querySelector("[role=alert]")?.textContent).toContain("Discard this new venue");
    await act(async () => [...container.querySelectorAll("button")].find((item) => item.textContent === "Discard this new venue")!.click());
    expect(container.textContent).not.toContain("Terrace");
    expect(navigationHeld()).toBe(false);
    expect(unloadHeld()).toBe(false);
    expect(document.activeElement?.textContent).toContain("the most allowed here");
  });
});
