import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import type { LocatedBottle, StockIdentity, StockLot, StockWorkspace } from "@/domains/custody/stock-read";
import { countStockStates, filterByStockState } from "./venue-wine-filters";
import { VenueWineView } from "./venue-wine-view";

vi.mock("motion/react", () => ({
  motion: {
    button: (props: Record<string, unknown>) => {
      const { children, whileTap: _tap, transition: _transition, ...dom } = props;
      return createElement("button", dom, children as ReactNode);
    },
  },
}));

const observation = { startedAt: "2026-10-14T12:00:00.000Z", completedAt: "2026-10-14T12:00:02.000Z", consistency: "multiquery" as const };
const cellar = id(30);
const bar = id(31);
const syrah: StockIdentity = {
  wineId: bottle.wineId, packageId: id(16), producerName: "Hillside Grower", wineName: "Syrah Réserve",
  vintageKind: "year", vintageYear: 2019, volumeMl: 750,
};
const brut: StockIdentity = {
  wineId: id(20), packageId: id(21), producerName: "Coastal Cellars", wineName: "Brut",
  vintageKind: "non_vintage", vintageYear: null, volumeMl: 750,
};
const riesling: StockIdentity = {
  wineId: id(24), packageId: id(25), producerName: "River Slope", wineName: "Riesling",
  vintageKind: "year", vintageYear: 2022, volumeMl: 750,
};
const lot = (identity: StockIdentity, place: string, label: string, packageCount: number, lotId: string): StockLot => ({
  lotId, tenantId: scope.tenantId, venueId: scope.venueId, custodyLocationId: place, locationLabel: label,
  packageCount, packageVolumeMl: identity.volumeMl, materializedCount: 0, identity,
});
const openSyrah: LocatedBottle = {
  bottle: { ...bottle, bottleId: id(100), remainingMl: 300 },
  custodyLocationId: bar, locationLabel: "Bar", identity: syrah,
};
const preparedRiesling: LocatedBottle = {
  bottle: { ...bottle, bottleId: id(101), wineId: riesling.wineId, lotId: id(26), status: "sealed", remainingMl: 750 },
  custodyLocationId: cellar, locationLabel: "Cellar", identity: riesling,
};
const fixture: StockWorkspace = {
  actorUserId: id(90), scope, observation,
  context: { businessName: "Business", venueName: "Venue" },
  bottles: [openSyrah, preparedRiesling],
  lots: [
    lot(syrah, bar, "Bar", 2, bottle.lotId),
    lot(brut, cellar, "Cellar", 6, id(22)),
    lot(riesling, cellar, "Cellar", 1, id(26)),
  ],
};

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({
    matches: true, media: "", onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const render = (input: StockWorkspace) => act(async () => root.render(<VenueWineView data={input} />));
const rows = () => [...container.querySelectorAll<HTMLLIElement>("li[data-package-id]")];
const rowNames = () => rows().map((item) => item.querySelector("h4")!.textContent);
const status = () => container.querySelector('[role="status"]')!.textContent;
const searchInput = () => [...container.querySelectorAll("label")].find((node) => node.textContent?.startsWith("Filter wines"))!.querySelector<HTMLInputElement>("input")!;
const chip = (labelStart: string) => [...container.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Filter by stock state"] button')]
  .find((node) => node.textContent?.startsWith(labelStart));
const clearSearchButton = () => container.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]');
const clearFiltersButton = () => [...container.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent === "Clear filters");
const click = (node: HTMLElement) => act(async () => node.click());
async function typeQuery(value: string) {
  await act(async () => {
    const input = searchInput();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("venue wine stock-state filters and inline clear", () => {
  it("filters by open bottles, not set up yet, and sealed bottles with accurate cross-filtered counts", async () => {
    await render(fixture);
    expect(chip("All")!.textContent).toBe("All (3)");
    expect(chip("Open bottles")!.textContent).toBe("Open bottles (1)");
    expect(chip("Not set up yet")!.textContent).toBe("Not set up yet (2)");
    expect(chip("Sealed bottles")!.textContent).toBe("Sealed bottles (3)");
    for (const button of container.querySelectorAll('[role="group"] button')) {
      expect(button.className).toContain("min-h-11");
    }

    await click(chip("Open bottles")!);
    expect(chip("Open bottles")!.getAttribute("aria-pressed")).toBe("true");
    expect(chip("Open bottles")!.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(chip("All")!.querySelector('svg[aria-hidden="true"]')).toBeNull();
    expect(rowNames()).toEqual(["Syrah Réserve"]);
    expect(status()).toBe("Showing 1 of 3 wines");
    expect(clearFiltersButton()).toBeDefined();

    await click(chip("Not set up yet")!);
    expect(rowNames()).toEqual(["Brut", "Syrah Réserve"]);

    await typeQuery("riesling");
    expect(chip("All")!.textContent).toBe("All (1)");
    expect(chip("Not set up yet")!.textContent).toBe("Not set up yet (0)");
    expect(rows()).toHaveLength(0);
    expect(status()).toBe("No wine matches these filters.");

    await click(clearFiltersButton()!);
    expect(chip("All")!.getAttribute("aria-pressed")).toBe("true");
    expect(searchInput().value).toBe("");
    expect(rowNames()).toEqual(["Brut", "Syrah Réserve", "Riesling"]);
    expect(clearFiltersButton()).toBeUndefined();
    expect(document.activeElement).toBe(searchInput());
  });

  it("shows an inline 44px clear button when typing and returns focus to the search input", async () => {
    await render(fixture);
    expect(clearSearchButton()).toBeNull();

    await typeQuery("brut");
    const clear = clearSearchButton()!;
    expect(clear.className).toContain("size-11");
    expect(clear.closest("label")).toBeNull();
    expect(rowNames()).toEqual(["Brut"]);

    await click(clear);
    expect(searchInput().value).toBe("");
    expect(clearSearchButton()).toBeNull();
    expect(rowNames()).toHaveLength(3);
    expect(document.activeElement).toBe(searchInput());
  });

  it("closes an open wine detail panel when a stock-state chip hides that wine", async () => {
    await render(fixture);
    const brutRow = container.querySelector<HTMLLIElement>(`li[data-package-id="${brut.packageId}"]`)!;
    const showPlaces = [...brutRow.querySelectorAll("button")].find((node) => node.textContent?.startsWith("Show places"))!;
    await click(showPlaces);
    expect(container.querySelector('section[id*="-detail-"]')).not.toBeNull();

    await click(chip("Open bottles")!);
    expect(container.querySelector('section[id*="-detail-"]')).toBeNull();

    await click(chip("All")!);
    expect(container.querySelector('section[id*="-detail-"]')).toBeNull();
  });

  it("never counts unknown or conflicting stock as sealed or unprepared", () => {
    const unknown = {
      packageId: id(50),
      identity: brut,
      places: [{ custodyLocationId: bar, label: "Bar" }],
      sealedPackages: null,
      preparedSealed: 0,
      unpreparedPackages: null,
      openBottles: 1,
      remainingOpenMl: 300,
      conflicting: true,
      onHand: null,
    };
    expect(countStockStates([unknown])).toEqual({ all: 1, open: 1, unprepared: 0, sealed: 0 });
    expect(filterByStockState([unknown], "open")).toHaveLength(1);
    expect(filterByStockState([unknown], "sealed")).toHaveLength(0);
    expect(filterByStockState([unknown], "unprepared")).toHaveLength(0);
  });

  it("keeps a wine with confirmed cellar stock in Sealed and Not set up yet when another place is unknown", async () => {
    const unknownBarBrut: LocatedBottle = {
      bottle: { ...bottle, bottleId: id(109), wineId: brut.wineId },
      custodyLocationId: bar, locationLabel: "Bar", identity: brut,
    };
    await render({ ...fixture, bottles: [openSyrah, preparedRiesling, unknownBarBrut] });

    expect(chip("Sealed bottles")!.textContent).toBe("Sealed bottles (3)");
    expect(chip("Not set up yet")!.textContent).toBe("Not set up yet (2)");

    await click(chip("Sealed bottles")!);
    expect(rowNames()).toEqual(["Brut", "Syrah Réserve", "Riesling"]);
    const brutRow = container.querySelector<HTMLLIElement>(`li[data-package-id="${brut.packageId}"]`)!;
    const sealedDd = [...brutRow.querySelectorAll("dt")].find((dt) => dt.textContent === "Sealed bottles")?.nextElementSibling;
    expect(sealedDd?.textContent).toBe("Unknown");

    await click(chip("Not set up yet")!);
    expect(rowNames()).toEqual(["Brut", "Syrah Réserve"]);
  });

  it("scrolls focus into view when Clear filters returns focus to the search input", async () => {
    await render(fixture);
    const focusSpy = vi.spyOn(searchInput(), "focus");
    await click(chip("Open bottles")!);
    await click(clearFiltersButton()!);
    expect(focusSpy).toHaveBeenCalledWith();
  });
});
