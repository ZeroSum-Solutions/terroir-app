import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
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
async function type(value: string) { await act(async () => { const input = control<HTMLInputElement>("Filter by");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); }); }
async function choose(labelStart: string, value: string) { await act(async () => { const select = control<HTMLSelectElement>(labelStart);
  select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); }); }
const value = (item: Element, label: string) => [...item.querySelectorAll("dt")].find((dt) => dt.textContent === label)?.nextElementSibling?.textContent;

describe("read-only venue wine view", () => {
  it("rolls fixture stock into one labelled row per wine and format without fetching", async () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    await render(data);
    expect(container.querySelector("h3")!.textContent).toBe("Wines in this venue");
    expect(rows()).toHaveLength(2);
    const [first, second] = rows();
    expect(first.textContent).toContain("Coastal Cellars"); expect(first.textContent).toContain("NV · 750 ml");
    expect(value(first, "On hand")).toBe("6"); expect(value(first, "Places")).toBe("Cellar");
    expect(second.textContent).toContain("Syrah Réserve"); expect(second.textContent).toContain("2019 · 750 ml");
    expect(value(second, "On hand")).toBe("7"); expect(value(second, "Sealed packages")).toBe("6"); expect(value(second, "Unprepared packages")).toBe("6");
    expect(value(second, "Open bottles")).toBe("1 · 300 ml remaining"); expect(value(second, "Places")).toBe("Bar, Cellar");
    expect(status()).toBe("Showing 2 of 2 wines");
    expect(container.textContent).toContain("2 wines · Sealed packages 12 · Open bottles 1 with 300 ml remaining");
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
    expect(value(rows()[0], "Sealed packages")).toBe("2"); expect(value(rows()[0], "On hand")).toBe("3"); expect(value(rows()[0], "Places")).toBe("Bar");
    expect(status()).toBe("Showing 1 of 1 wine");
    expect(container.textContent).toContain("1 wine · Sealed packages 2");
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
    expect(status()).toBe("No current stock records observed."); expect(rows()).toHaveLength(0);
    await render(data);
    await choose("Place", cellar); await choose("Sort by", "vintage"); await type("nothing like this");
    expect(status()).toBe("No wine matches these filters."); expect(rows()).toHaveLength(0);
    const clear = [...container.querySelectorAll("button")].find((node) => node.textContent === "Clear filters")!;
    expect(clear.className).toContain("min-h-11");
    await act(async () => clear.click());
    expect(control<HTMLInputElement>("Filter by").value).toBe(""); expect(control<HTMLSelectElement>("Place").value).toBe("");
    expect(control<HTMLSelectElement>("Sort by").value).toBe("name");
    expect(status()).toBe("Showing 2 of 2 wines"); expect(container.querySelector("button")).toBeNull();
  });
  it("reads unknown and conflicting quantities as words, never zero", async () => {
    const sealedAtShelf: LocatedBottle = { ...open, bottle: { ...open.bottle, bottleId: id(101), status: "sealed", remainingMl: 750 }, custodyLocationId: id(32), locationLabel: "Shelf" };
    const unknownOpen: LocatedBottle = { ...open, custodyLocationId: id(33), locationLabel: "Pass", identity: brut, bottle: { ...open.bottle, bottleId: id(102), wineId: brut.wineId } };
    await render({ ...data, bottles: [open, sealedAtShelf, unknownOpen] });
    const [brutRow, syrahRow] = rows();
    expect(value(brutRow, "On hand")).toBe("Unknown"); expect(value(brutRow, "Sealed packages")).toBe("Unknown");
    expect(syrahRow.textContent).toContain("Records changed during the read. Refresh."); expect(value(syrahRow, "On hand")).toBe("Unknown");
    expect(container.textContent).toContain("Sealed packages Unknown");
  });
  it("shows the unavailable message and no quantities when identities conflict", async () => {
    await render({ ...data, bottles: [], lots: [lot(syrah, cellar, "Cellar", 4, bottle.lotId), lot({ ...syrah, wineName: "Other" }, bar, "Bar", 2, id(23))] });
    expect(status()).toBe("Wine view unavailable: records do not agree. Refresh the stock read.");
    expect(rows()).toHaveLength(0); expect(container.querySelector("select")).toBeNull();
  });
});
