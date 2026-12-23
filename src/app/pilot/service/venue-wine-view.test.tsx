import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { historyEvent, historyFixture } from "@/domains/custody/bottle-history.test-helper";
import type { LocatedBottle, StockIdentity, StockLot, StockWorkspace } from "@/domains/custody/stock-read";
import { VenueWineView } from "./venue-wine-view";

vi.mock("motion/react", () => ({ motion: { button: (props: Record<string, unknown>) => {
  const { children, whileTap: _tap, transition: _transition, ...dom } = props;
  return createElement("button", dom, children as ReactNode);
} } }));
const observation = { startedAt: "2026-10-14T12:00:00.000Z", completedAt: "2026-10-14T12:00:02.000Z", consistency: "multiquery" as const };
const cellar = id(30), bar = id(31);
const syrah: StockIdentity = { wineId: bottle.wineId, packageId: id(16), producerName: "Hillside Grower", wineName: "Syrah Réserve",
  vintageKind: "year", vintageYear: 2019, volumeMl: 750 };
const brut: StockIdentity = { wineId: id(20), packageId: id(21), producerName: "Coastal Cellars", wineName: "Brut", vintageKind: "non_vintage", vintageYear: null, volumeMl: 750 };
const lot = (identity: StockIdentity, place: string, label: string, packageCount: number, lotId: string): StockLot => ({ lotId, tenantId: scope.tenantId,
  venueId: scope.venueId, custodyLocationId: place, locationLabel: label, packageCount, packageVolumeMl: identity.volumeMl, materializedCount: 0, identity });
const open: LocatedBottle = { bottle: { ...bottle, bottleId: id(100), remainingMl: 300 }, custodyLocationId: bar, locationLabel: "Bar", identity: syrah };
const data: StockWorkspace = { actorUserId: id(90), scope, observation, context: { businessName: "Business", venueName: "Venue" },
  bottles: [open], lots: [lot(syrah, cellar, "Cellar", 4, bottle.lotId), lot(syrah, bar, "Bar", 2, bottle.lotId), lot(brut, cellar, "Cellar", 6, id(22))] };
let root: Root; let container: HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const render = (input: StockWorkspace) => act(async () => root.render(<VenueWineView data={input} />));
const rows = () => [...container.querySelectorAll<HTMLLIElement>("li")];
const status = () => container.querySelector('[role="status"]')!.textContent;
const control = <T extends HTMLElement>(labelStart: string) => [...container.querySelectorAll("label")].find((node) => node.textContent?.startsWith(labelStart))!.querySelector<T>("input, select")!;
async function type(value: string) { await act(async () => { const input = control<HTMLInputElement>("Filter wines");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); }); }
async function choose(labelStart: string, value: string) { await act(async () => { const select = control<HTMLSelectElement>(labelStart);
  select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); }); }
const button = (textStart: string, scopeNode: ParentNode = container) => [...scopeNode.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.startsWith(textStart));
const value = (item: Element, label: string) => [...item.querySelectorAll("dt")].find((dt) => dt.textContent === label)?.nextElementSibling?.textContent;

describe("read-only venue wine view", () => {
  it("rolls fixture stock into one labelled row per wine and format without fetching", async () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    await render(data);
    expect(container.querySelector("h3")!.textContent).toBe("Every wine here");
    expect(rows()).toHaveLength(2);
    const [first, second] = rows();
    expect(first.textContent).toContain("Coastal Cellars"); expect(first.textContent).toContain("NV · 750 ml");
    expect(value(first, "On hand")).toBe("6"); expect(value(first, "Places")).toBe("Cellar");
    expect(second.textContent).toContain("Syrah Réserve"); expect(second.textContent).toContain("2019 · 750 ml");
    expect(value(second, "On hand")).toBe("7"); expect(value(second, "Sealed bottles")).toBe("6"); expect(value(second, "Not set up yet")).toBe("6");
    expect(value(second, "Open bottles")).toBe("1 · 300 ml left"); expect(value(second, "Places")).toBe("Bar, Cellar");
    expect(status()).toBe("Showing 2 of 2 wines");
    expect(container.textContent).toContain("2 wines · Sealed bottles 12 · Open bottles 1 with 300 ml left");
    for (const node of container.querySelectorAll("input, select")) expect(node.className).toContain("min-h-12");
    expect(container.textContent).not.toMatch(/cost|price|\$/i);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("filters by text and narrows quantities to one place", async () => {
    await render(data);
    await type("reserve 2019");
    expect(rows()).toHaveLength(1); expect(status()).toBe("Showing 1 of 2 wines");
    await type("");
    await choose("Place", bar);
    expect(rows()).toHaveLength(1);
    expect(value(rows()[0], "Sealed bottles")).toBe("2"); expect(value(rows()[0], "On hand")).toBe("3"); expect(value(rows()[0], "Places")).toBe("Bar");
    expect(status()).toBe("Showing 1 of 1 wine");
    expect(container.textContent).toContain("1 wine · Sealed bottles 2");
    expect([...control<HTMLSelectElement>("Place").options].map((option) => option.text)).toEqual(["All places", "Bar", "Cellar"]);
  });
  it("re-sorts by quantity and by vintage", async () => {
    await render(data);
    const names = () => rows().map((item) => item.querySelector("h4")!.textContent);
    expect(names()).toEqual(["Brut", "Syrah Réserve"]);
    await choose("Sort by", "quantity"); expect(names()).toEqual(["Syrah Réserve", "Brut"]);
    await choose("Sort by", "vintage"); expect(names()).toEqual(["Syrah Réserve", "Brut"]);
    await choose("Sort by", "name"); expect(names()).toEqual(["Brut", "Syrah Réserve"]);
  });
  it("shows no-stock and no-match states, and Clear filters resets every control", async () => {
    await render({ ...data, bottles: [], lots: [] });
    expect(status()).toBe("No stock recorded here yet."); expect(rows()).toHaveLength(0);
    await render(data);
    await choose("Place", cellar); await choose("Sort by", "vintage"); await type("nothing like this");
    expect(status()).toBe("No wine matches these filters."); expect(rows()).toHaveLength(0);
    const clear = [...container.querySelectorAll("button")].find((node) => node.textContent === "Clear filters")!;
    expect(clear.className).toContain("min-h-11");
    await act(async () => clear.click());
    expect(control<HTMLInputElement>("Filter wines").value).toBe(""); expect(control<HTMLSelectElement>("Place").value).toBe("");
    expect(control<HTMLSelectElement>("Sort by").value).toBe("name");
    // Each wine row now has its own detail toggle, so only Clear filters must be gone.
    expect(status()).toBe("Showing 2 of 2 wines"); expect(button("Clear filters")).toBeUndefined();
  });
  it("reads unknown and conflicting quantities as words, never zero", async () => {
    const sealedAtShelf: LocatedBottle = { ...open, bottle: { ...open.bottle, bottleId: id(101), status: "sealed", remainingMl: 750 }, custodyLocationId: id(32), locationLabel: "Shelf" };
    const unknownOpen: LocatedBottle = { ...open, custodyLocationId: id(33), locationLabel: "Pass", identity: brut, bottle: { ...open.bottle, bottleId: id(102), wineId: brut.wineId } };
    await render({ ...data, bottles: [open, sealedAtShelf, unknownOpen] });
    const [brutRow, syrahRow] = rows();
    expect(value(brutRow, "On hand")).toBe("Unknown"); expect(value(brutRow, "Sealed bottles")).toBe("Unknown");
    expect(syrahRow.textContent).toContain("Stock changed while loading. Refresh stock."); expect(value(syrahRow, "On hand")).toBe("Unknown");
    expect(container.textContent).toContain("Sealed bottles Unknown");
  });
  it("shows the unavailable message and no quantities when identities conflict", async () => {
    await render({ ...data, bottles: [], lots: [lot(syrah, cellar, "Cellar", 4, bottle.lotId), lot({ ...syrah, wineName: "Other" }, bar, "Bar", 2, id(23))] });
    expect(status()).toBe("Wines can’t be listed: stock changed while it was loading. Refresh stock.");
    expect(rows()).toHaveLength(0); expect(container.querySelector("select")).toBeNull();
  });
});

describe("read-only wine detail", () => {
  const wineRow = (packageId: string) => container.querySelector<HTMLLIElement>(`li[data-package-id="${packageId}"]`)!;
  const panel = () => container.querySelector<HTMLElement>('section[id*="-detail-"]');
  const place = (placeId: string) => panel()!.querySelector<HTMLLIElement>(`li[data-place-id="${placeId}"]`)!;
  const click = (node: HTMLElement) => act(async () => node.click());
  // Opening a wine asks once whether this person may set its level. Nothing else is read until a bottle is chosen.
  const LEVELS = "/api/pilot/stock/levels?";
  const levelsUnset = () => Response.json({ version: 1, accountId: data.actorUserId, businessId: scope.tenantId, venueId: scope.venueId, canEdit: false, levels: [] });
  const otherReads = (fetch: { mock: { calls: unknown[][] } }) => fetch.mock.calls.filter(([url]) => !String(url).startsWith(LEVELS));
  beforeEach(() => { vi.stubGlobal("fetch", vi.fn(async () => levelsUnset())); });
  const sealedBar: LocatedBottle = { ...open, bottle: { ...open.bottle, bottleId: id(103), status: "sealed", remainingMl: 750 } };
  const withSealed: StockWorkspace = { ...data, bottles: [sealedBar, open] };

  it("asks once for the level of the wine that is opened, and shows it to someone who may set it", async () => {
    const level = { packageId: syrah.packageId, producerName: "Hillside Grower", wineName: "Syrah Réserve", vintageKind: "year", vintageYear: 2019, packageKind: "bottle", volumeMl: 750, minPackages: 6, levelVersion: 1 };
    const fetch = vi.fn(async (_url: string) => Response.json({ version: 1, accountId: data.actorUserId, businessId: scope.tenantId, venueId: scope.venueId, canEdit: true, levels: [level] }));
    vi.stubGlobal("fetch", fetch);
    await render(withSealed);
    expect(fetch).not.toHaveBeenCalled();
    await click(button("Show places", wineRow(syrah.packageId))!);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`${LEVELS}businessId=${scope.tenantId}&venueId=${scope.venueId}&packageId=${syrah.packageId}`]);
    expect(panel()!.textContent).toContain("Keep at least");
    expect(panel()!.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("6");
  });

  it("opens one wine at a time with per-place quantities and prepared bottles, and closes it", async () => {
    const fetch = vi.fn(async (_url: string) => levelsUnset()); vi.stubGlobal("fetch", fetch);
    await render(withSealed);
    const toggle = button("Show places", wineRow(syrah.packageId))!;
    expect(toggle.className).toContain("min-h-11"); expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("Hillside Grower Syrah Réserve 2019 750 ml");
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true"); expect(toggle.textContent).toMatch(/^Hide places/);
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)).toBe(panel());
    expect(panel()!.querySelector("h5")!.textContent).toBe("Syrah Réserve");
    expect(panel()!.textContent).toContain("Hillside Grower"); expect(panel()!.textContent).toContain("2019 · 750 ml");
    expect([...panel()!.querySelectorAll("h6")].map((node) => node.textContent)).toEqual(["Bar", "Cellar"]);
    expect(value(place(bar), "Sealed bottles")).toBe("2"); expect(value(place(bar), "Not set up yet")).toBe("1");
    expect(value(place(bar), "Open bottles")).toBe("1 · 300 ml left");
    expect([...place(bar).querySelectorAll("li[data-bottle-id]")].map((node) => node.getAttribute("data-bottle-id"))).toEqual([id(100), id(103)]);
    expect(place(bar).querySelector(`li[data-bottle-id="${id(100)}"]`)!.textContent).toContain("Open · 300 of 750 ml");
    expect(place(bar).querySelector('[role="meter"]')!.getAttribute("aria-valuetext")).toBe("300 of 750 ml remaining");
    expect(place(bar).querySelector(`li[data-bottle-id="${id(103)}"]`)!.textContent).toContain("Sealed · 750 of 750 ml");
    expect(place(bar).querySelectorAll('[role="meter"]')).toHaveLength(1);
    expect(value(place(cellar), "Sealed bottles")).toBe("4");
    expect(place(cellar).textContent).toContain("No bottles set up one by one in this place.");
    for (const node of panel()!.querySelectorAll("button")) expect(node.className).toContain("min-h-11");
    expect(container.textContent).not.toMatch(/cost|price|\$/i);
    // Opening another wine closes the first one.
    await click(button("Show places", wineRow(brut.packageId))!);
    expect(container.querySelectorAll('section[id*="-detail-"]')).toHaveLength(1);
    expect(panel()!.querySelector("h5")!.textContent).toBe("Brut"); expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await click(button("Close", panel()!)!);
    expect(panel()).toBeNull(); expect(document.activeElement).toBe(button("Show places", wineRow(brut.packageId)));
    await click(toggle); await click(toggle);
    expect(panel()).toBeNull();
    expect(otherReads(fetch)).toEqual([]);
  });
  it("reads unknown and conflicting place quantities as words, never zero", async () => {
    const sealedAtShelf: LocatedBottle = { ...open, bottle: { ...open.bottle, bottleId: id(101), status: "sealed", remainingMl: 750 }, custodyLocationId: id(32), locationLabel: "Shelf" };
    const unknownOpen: LocatedBottle = { ...open, custodyLocationId: id(33), locationLabel: "Pass", identity: brut, bottle: { ...open.bottle, bottleId: id(102), wineId: brut.wineId } };
    await render({ ...data, bottles: [open, sealedAtShelf, unknownOpen] });
    await click(button("Show places", wineRow(brut.packageId))!);
    expect(value(place(id(33)), "Sealed bottles")).toBe("Unknown"); expect(value(place(id(33)), "Not set up yet")).toBe("Unknown");
    await click(button("Show places", wineRow(syrah.packageId))!);
    expect(place(id(32)).textContent).toBe("ShelfStock changed while loading. Refresh stock.");
    expect(place(id(32)).textContent).not.toMatch(/\d/);
    expect(place(id(32)).querySelector("dl")).toBeNull();
    expect(place(id(32)).querySelector("li[data-bottle-id]")).toBeNull();
    expect(value(place(cellar), "Sealed bottles")).toBe("4");
  });
  it("disambiguates detail button names when two packages share a description", async () => {
    const duplicate: StockIdentity = { ...syrah, packageId: id(99) };
    await render({ ...data, lots: [...data.lots, { ...data.lots[0], lotId: id(98), identity: duplicate }] });
    const first = button("Show places", wineRow(syrah.packageId))!.textContent;
    const second = button("Show places", wineRow(duplicate.packageId))!.textContent;
    expect(first).not.toBe(second);
    expect(first).toContain(syrah.packageId.slice(-6));
    expect(second).toContain(duplicate.packageId.slice(-6));
  });
  it("mounts read-only history for exactly the chosen bottle only when it is picked", async () => {
    const chosen = { ...bottle, bottleId: id(100) };
    const events = [historyEvent(1, { bottleId: chosen.bottleId, before: { ...chosen, remainingMl: 750, stateVersion: 1 }, after: { ...chosen, remainingMl: 300, stateVersion: 2 } })];
    const fetch = vi.fn(async (url: string) => url.startsWith(LEVELS) ? levelsUnset() : Response.json(historyFixture({ events, bottle: { ...chosen, remainingMl: 300, stateVersion: 2 } })));
    vi.stubGlobal("fetch", fetch);
    await render(withSealed);
    await click(button("Show places", wineRow(syrah.packageId))!);
    expect(otherReads(fetch)).toEqual([]);
    const view = button("View history", place(bar).querySelector(`li[data-bottle-id="${id(100)}"]`)!)!;
    expect(view.className).toContain("min-h-11"); expect(view.getAttribute("aria-expanded")).toBe("false");
    await click(view); await act(async () => {});
    expect(otherReads(fetch)).toHaveLength(1);
    expect(fetch).toHaveBeenCalledWith(`/api/pilot/physical/history?businessId=${scope.tenantId}&venueId=${scope.venueId}&bottleId=${id(100)}`, expect.objectContaining({ cache: "no-store" }));
    expect(view.getAttribute("aria-expanded")).toBe("true"); expect(view.textContent).toMatch(/^Hide history/);
    const history = container.querySelector('section[aria-label="Bottle history entries"]')!;
    expect(history.closest(`li[data-bottle-id="${id(100)}"]`)).not.toBeNull();
    expect(history.textContent).toContain("Looking at history doesn’t change");
    expect(button("Undo", history)).toBeUndefined(); expect(history.querySelector('input[type="checkbox"]')).toBeNull();
    await click(view);
    expect(container.querySelector('section[aria-label="Bottle history entries"]')).toBeNull();
    expect(otherReads(fetch)).toHaveLength(1);
  });
  it("closes a detail panel when a filter hides its wine and keeps it closed when the wine returns", async () => {
    await render(withSealed);
    await click(button("Show places", wineRow(brut.packageId))!);
    expect(panel()).not.toBeNull();
    await type("syrah");
    expect(panel()).toBeNull();
    await type("");
    expect(panel()).toBeNull(); expect(button("Show places", wineRow(brut.packageId))!.getAttribute("aria-expanded")).toBe("false");
    await click(button("Show places", wineRow(syrah.packageId))!);
    await choose("Place", bar);
    expect([...panel()!.querySelectorAll("h6")].map((node) => node.textContent)).toEqual(["Bar"]);
    await choose("Place", cellar);
    expect([...panel()!.querySelectorAll("h6")].map((node) => node.textContent)).toEqual(["Cellar"]);
    expect(container.querySelector("li[data-bottle-id]")).toBeNull();
  });
});
