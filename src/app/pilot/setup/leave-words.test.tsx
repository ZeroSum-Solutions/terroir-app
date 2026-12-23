import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VenueSettingsView } from "@/domains/pilot/venue-settings/contract";
import { VenueEditor, AddVenueForm } from "./venue-panel";
import { VenueSettingsPanel } from "./venue-settings/venue-settings-panel";

const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const roots: Root[] = [];
beforeEach(() => { (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; Element.prototype.scrollIntoView = vi.fn(); });
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });
async function show(page: React.ReactElement) {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  await act(async () => root.render(page));
  return container;
}
function type(element: Element | null, value: string) {
  const input = element as HTMLInputElement | HTMLTextAreaElement;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
/** What a tab or link does: the page may veto it. */
const tryTab = async () => { const event = new CustomEvent("terroir:workspace-navigation", { cancelable: true, detail: { destination: "/pilot/count" } }); await act(async () => { window.dispatchEvent(event); }); return event.defaultPrevented; };
const words = (page: Element) => page.querySelector("[role=alert]")?.textContent ?? "";
const venue = { venueId: id(2), venueName: "Dining room", places: ["Cellar"], listedWines: 0 } as never;

describe("a tab that is turned away says why", () => {
  it("in Add rooms", async () => {
    const page = await show(<VenueEditor businessId={id(1)} venue={venue} cleared={0} onSaved={() => undefined} />);
    expect(await tryTab()).toBe(false);
    await act(async () => type(page.querySelector("textarea"), "Back room"));
    expect(await tryTab()).toBe(true);
    expect(words(page)).toContain("Save venue changes");
    expect(words(page)).toContain("then leave");
  });
  it("when a new venue is half typed, and the words go once it is cleared", async () => {
    const page = await show(<details open><summary>Add another venue</summary><AddVenueForm account="a" businessId={id(1)} venueCount={2} cleared={0} onAdded={() => undefined} /></details>);
    await act(async () => type(page.querySelector("input"), "Terrace"));
    expect(await tryTab()).toBe(true);
    expect(words(page)).toContain("Add this venue");
    await act(async () => type(page.querySelector("input"), ""));
    expect(words(page)).toBe("");
  });
  it("in Venue settings", async () => {
    const settings = { version: 1, businessId: id(1), venueId: id(2), settingsVersion: 0, timeZone: null, dayStartHour: null, currency: null, updatedAt: null, canEdit: true, recordedCurrencies: [], accountId: id(90) } as unknown as VenueSettingsView;
    const page = await show(<VenueSettingsPanel settings={settings} refresh={async () => null} onSomeoneElse={() => undefined} onRefused={() => undefined} cleared={0} venueName="Dining room" hidden={false} onFinished={() => undefined} />);
    expect(await tryTab()).toBe(false);
    const select = [...page.querySelectorAll("label")].find((item) => item.textContent?.startsWith("Currency"))!.querySelector("select")!;
    await act(async () => { select.value = "EUR"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(await tryTab()).toBe(true);
    expect(words(page)).toContain("aren’t saved");
  });
});
