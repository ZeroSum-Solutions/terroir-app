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
  it("when another tab fills the venue limit while this one's add is still on its way", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => undefined)));
    const form = (count: number) => <details open><summary>Add another venue</summary><AddVenueForm account="a" businessId={id(1)} venueCount={count} cleared={0} onAdded={() => undefined} /></details>;
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container); roots.push(root);
    await act(async () => root.render(form(19)));
    await act(async () => type(container.querySelector("input"), "Terrace"));
    await act(async () => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await act(async () => root.render(form(20)));
    expect(await tryTab()).toBe(true);
    expect(words(container)).toContain("still being added");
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

describe("the words say what is true of the step and of what is running", () => {
  const settings = { version: 1, businessId: id(1), venueId: id(2), settingsVersion: 0, timeZone: null, dayStartHour: null, currency: null, updatedAt: null, canEdit: true, recordedCurrencies: [], accountId: id(90) } as unknown as VenueSettingsView;
  const click = async (page: Element, text: string) => { await act(async () => { [...page.querySelectorAll("button")].find((item) => item.textContent === text)!.click(); }); };
  const choose = async (page: Element) => {
    const select = [...page.querySelectorAll("label")].find((item) => item.textContent?.startsWith("Currency"))!.querySelector("select")!;
    await act(async () => { select.value = "EUR"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  };
  const said = (page: Element) => [...page.querySelectorAll("[role=alert]")].map((item) => item.textContent).join(" | ");
  let pending: Array<(value: VenueSettingsView | null) => void>;
  const open = () => show(<VenueSettingsPanel settings={settings} refresh={() => new Promise((done) => { pending.push(done); })} onSomeoneElse={() => undefined} onRefused={() => undefined} cleared={0} venueName="Dining room" hidden={false} onFinished={() => undefined} />);
  beforeEach(() => { pending = []; });
  it("names only buttons the check step has", async () => {
    const page = await open();
    await choose(page); await click(page, "Check changes");
    expect(await tryTab()).toBe(true);
    expect(words(page)).toContain("Save these settings");
    expect(words(page)).not.toContain("Undo my changes");
  });
  it("does not say a save is running while what is saved is being read", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    const page = await open();
    await choose(page); await click(page, "Check changes");
    await act(async () => { [...page.querySelectorAll("button")].find((item) => item.textContent === "Save these settings")!.click(); });
    await act(async () => { pending.shift()!(null); });
    await click(page, "Check what is saved now");
    expect(await tryTab()).toBe(true);
    expect(said(page)).not.toContain("still being saved");
    expect(said(page)).toContain("being read");
  });
  it("draws the words when a read of what is saved holds the page and nothing else is shown", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => { const body = JSON.parse(String(init?.body)); return Response.json({ version: 1, kind: "venue_settings", businessId: body.businessId, venueId: body.venueId, settingsVersion: 1, ...body.settings, outcome: "saved", replayed: false }); }));
    const page = await open();
    await choose(page); await click(page, "Check changes"); await click(page, "Save these settings");
    await click(page, "Check what is saved now");
    expect(await tryTab()).toBe(true);
    expect(said(page)).toContain("being read");
  });
  it("follow the step after the tab was refused, without another try", async () => {
    const page = await open();
    await choose(page);
    expect(await tryTab()).toBe(true);
    expect(words(page)).toContain("Undo my changes");
    await click(page, "Check changes");
    expect(words(page)).toContain("Keep editing and undo them there");
    expect(words(page)).not.toContain("Undo my changes");
    await click(page, "Keep editing");
    expect(words(page)).toContain("Undo my changes");
  });
  it("stop saying a save is running once it has failed, and don't say it wasn't saved when that isn't known", async () => {
    let fail!: () => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise((_done, reject) => { fail = () => reject(new TypeError("offline")); })));
    const page = await open();
    await choose(page); await click(page, "Check changes"); await click(page, "Save these settings");
    expect(await tryTab()).toBe(true);
    expect(said(page)).toContain("still being saved");
    await act(async () => { fail(); });
    // The page now reads what is stored, by itself.
    expect(said(page)).not.toContain("still being saved");
    expect(said(page)).toContain("being read");
    await act(async () => { pending.shift()!(settings); });
    expect(said(page)).not.toContain("being read");
    expect(said(page)).toContain("You still have changes on this page.");
    expect(said(page)).not.toContain("aren’t saved");
  });
});

describe("a tab refused by more than one form", () => {
  const add = (count: number) => <AddVenueForm account="a" businessId={id(1)} venueCount={count} cleared={0} onAdded={() => undefined} />;
  it("is explained once, by the first form, so the page scrolls once", async () => {
    const page = await show(<><VenueEditor businessId={id(1)} venue={venue} cleared={0} onSaved={() => undefined} />{add(2)}</>);
    const [first, second] = [...page.querySelectorAll("textarea")];
    await act(async () => { type(first, "Back room"); type(second, "Bar"); });
    expect(await tryTab()).toBe(true);
    expect(page.querySelectorAll("[role=alert]")).toHaveLength(1);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
  });
  it("changes from typed to being added while the line is shown", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => undefined)));
    const page = await show(add(2));
    await act(async () => type(page.querySelector("input"), "Terrace"));
    expect(await tryTab()).toBe(true);
    expect(words(page)).toContain("Press Add this venue");
    await act(async () => { page.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(words(page)).toContain("still being added");
    expect(words(page)).not.toContain("Press Add this venue");
  });
  it("waits to scroll until the page is no longer hidden", async () => {
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container); roots.push(root);
    const draw = (hidden: boolean) => act(async () => root.render(<div hidden={hidden}>{add(2)}</div>));
    await draw(false);
    await act(async () => type(container.querySelector("input"), "Terrace"));
    await draw(true);
    expect(await tryTab()).toBe(true);
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
    await draw(false);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
  });
});
