import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";
import { StorageList } from "./storage-list";
import { button, command, field, fill, plainRow, pretendStorage, settle } from "./storage-test-helpers";

const page = vi.hoisted(() => ({ went: [] as string[], query: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/pilot/storage",
  useRouter: () => ({ push: (href: string) => { page.went.push(href); } }),
  useSearchParams: () => new URLSearchParams(page.query),
}));

let server: Awaited<ReturnType<typeof pretendStorage>>;
let kitchen: string;
let garage: string;

beforeEach(async () => {
  Object.assign(page, { went: [], query: "" });
  server = await pretendStorage();
  kitchen = await server.world.addPlace(server.cellar, "Kitchen");
  garage = await server.world.addPlace(server.cellar, "Garage");
});

afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});

const open = async () => {
  const shown = await mount(<StorageList />);
  await settle();
  return shown;
};

const addUnit = (name: string, more: object = {}) =>
  command(server, { kind: "create_unit", name, look: "rack", placeId: kitchen, photo: null, rows: [plainRow], ...more });

const cardNames = (shown: HTMLElement) =>
  [...shown.querySelectorAll("li a")].map(
    (card) => [...card.querySelectorAll("span > span")].find((one) => !one.closest("[aria-hidden]"))?.textContent ?? "",
  );

const comeBack = async () => {
  await act(async () => requestPilotVisibilityCheck());
  await settle();
};

describe("StorageList capacity summary, occupancy meters, and unit filters", () => {
  it("hides the summary and filter bar for a single unit while rendering its occupancy bar inside the card", async () => {
    const rack = await addUnit("Solo rack", { rows: [{ ...plainRow, columns: 4 }] });
    const [b1, b2] = await server.world.addBottles(
      server.cellar,
      kitchen,
      { producerName: "Producer", wineName: "Wine", vintageKind: "year", vintageYear: 2021, volumeMl: 750 },
      2,
    );
    await command(server, {
      kind: "arrange",
      unitId: rack,
      expectedVersion: 1,
      moves: [
        { bottleId: b1, from: null, to: { row: 1, column: 1, place: 1 } },
        { bottleId: b2, from: null, to: { row: 1, column: 2, place: 1 } },
      ],
    });

    const shown = await open();
    expect(shown.querySelector('section[aria-label="Cellar capacity"]')).toBeNull();
    expect(shown.querySelector('section[aria-label="Filter and sort units"]')).toBeNull();
    const meter = shown.querySelector<HTMLElement>("li a [data-fill-pct]");
    expect(meter?.tagName).toBe("SPAN");
    expect(meter?.getAttribute("aria-hidden")).toBe("true");
    expect(meter?.dataset.fillPct).toBe("50");
  });

  it("summarizes total capacity with an accessible meter and hides redundant filter dimensions", async () => {
    await addUnit("Rack A", { rows: [{ ...plainRow, columns: 4 }] });
    await addUnit("Rack B", { rows: [{ ...plainRow, columns: 6 }] });

    const shown = await open();
    const summarySection = shown.querySelector('section[aria-label="Cellar capacity"]');
    expect(summarySection?.textContent).toContain("0 of 10 slots filled across 2 units");
    expect(summarySection?.textContent).toContain("10 open");

    const meter = summarySection?.querySelector('[role="meter"]');
    expect(meter?.getAttribute("aria-valuemin")).toBe("0");
    expect(meter?.getAttribute("aria-valuemax")).toBe("10");
    expect(meter?.getAttribute("aria-valuenow")).toBe("0");

    // Same look (rack), same place (Kitchen), and all have open slots -> only Sort units shows.
    expect(shown.querySelector('[aria-label="Filter by available space"]')).toBeNull();
    expect(shown.querySelector('[aria-label="Filter by storage type"]')).toBeNull();
    expect([...shown.querySelectorAll("label")].map((l) => l.textContent)).not.toContain("Filter by place");
    expect(field("Sort units").value).toBe("added");
  });

  it("filters by availability, storage type, and place with cross-filtered counts, and sorts deterministically", async () => {
    // Fridge in Kitchen: 2 slots, 2 filled (Full)
    const fridge = await addUnit("Kitchen fridge", { look: "fridge", placeId: kitchen, rows: [{ ...plainRow, columns: 2 }] });
    // Rack in Garage: 8 slots, 1 filled (7 open)
    const bigRack = await addUnit("Garage wall", { look: "rack", placeId: garage, rows: [plainRow, plainRow] });
    // Diamond bin in Garage: 4 slots, 3 filled (1 open)
    const bin = await addUnit("Garage bin", { look: "diamond", placeId: garage, rows: [{ ...plainRow, columns: 1, holds: 4, pile: true }] });

    const kitchenBottles = await server.world.addBottles(
      server.cellar,
      kitchen,
      { producerName: "Domaine A", wineName: "Blanc", vintageKind: "year", vintageYear: 2022, volumeMl: 750 },
      2,
    );
    await command(server, {
      kind: "arrange",
      unitId: fridge,
      expectedVersion: 1,
      moves: [
        { bottleId: kitchenBottles[0], from: null, to: { row: 1, column: 1, place: 1 } },
        { bottleId: kitchenBottles[1], from: null, to: { row: 1, column: 2, place: 1 } },
      ],
    });

    const garageBottles = await server.world.addBottles(
      server.cellar,
      garage,
      { producerName: "Domaine B", wineName: "Rouge", vintageKind: "year", vintageYear: 2019, volumeMl: 750 },
      4,
    );
    await command(server, {
      kind: "arrange",
      unitId: bigRack,
      expectedVersion: 1,
      moves: [{ bottleId: garageBottles[0], from: null, to: { row: 1, column: 1, place: 1 } }],
    });
    await command(server, {
      kind: "arrange",
      unitId: bin,
      expectedVersion: 1,
      moves: [
        { bottleId: garageBottles[1], from: null, to: { row: 1, column: 1, place: null } },
        { bottleId: garageBottles[2], from: null, to: { row: 1, column: 1, place: null } },
        { bottleId: garageBottles[3], from: null, to: { row: 1, column: 1, place: null } },
      ],
    });

    const shown = await open();

    // Summary: 6 of 14 slots filled across 3 units, 8 open
    const meter = shown.querySelector('[role="meter"]');
    expect(meter?.getAttribute("aria-valuenow")).toBe("6");
    expect(meter?.getAttribute("aria-valuemax")).toBe("14");
    expect(shown.querySelector('section[aria-label="Cellar capacity"]')?.textContent).toContain("8 open");

    // Default order preserved
    expect(cardNames(shown)).toEqual(["Kitchen fridge", "Garage wall", "Garage bin"]);

    // Sort by Most open slots: Garage wall (7 open), Garage bin (1 open), Kitchen fridge (0 open)
    await fill({ "Sort units": "open" });
    expect(cardNames(shown)).toEqual(["Garage wall", "Garage bin", "Kitchen fridge"]);

    // Sort by Most filled: Garage bin (3), Kitchen fridge (2), Garage wall (1)
    await fill({ "Sort units": "filled" });
    expect(cardNames(shown)).toEqual(["Garage bin", "Kitchen fridge", "Garage wall"]);

    // Filter by Full -> only Kitchen fridge; cross-filtered place options show Kitchen (1) and Garage (0)
    await click(button("Full (1)"));
    expect(cardNames(shown)).toEqual(["Kitchen fridge"]);
    expect(button("Full (1)").getAttribute("aria-pressed")).toBe("true");
    const placeLabels = [...field("Filter by place").querySelectorAll("option")].map((o) => o.textContent);
    expect(placeLabels).toEqual(["All places (1)", "Garage (0)", "Kitchen (1)"]);

    // Combine Full + Garage -> 0 matches -> empty filtered state with single Clear filters button
    await fill({ "Filter by place": garage });
    expect(cardNames(shown)).toEqual([]);
    expect(shown.textContent).toContain("No units match your current filters.");
    expect([...document.querySelectorAll("button")].filter((b) => b.textContent === "Clear filters")).toHaveLength(1);

    // Clear filters resets all controls and restores focus to the units heading
    await click(button("Clear filters"));
    expect(cardNames(shown)).toEqual(["Kitchen fridge", "Garage wall", "Garage bin"]);
    expect(field("Sort units").value).toBe("added");
    expect(document.activeElement?.tagName).toBe("H2");
    expect(document.activeElement?.textContent).toBe("Your units");
  });

  it("keeps filters visible when refresh reduces units to 1 while a filter is active, and restores focus if focused controls collapse", async () => {
    const rackA = await addUnit("Rack A", { placeId: kitchen });
    const rackB = await addUnit("Rack B", { placeId: garage });

    const shown = await open();
    await fill({ "Filter by place": garage });
    expect(cardNames(shown)).toEqual(["Rack B"]);

    // Delete Rack B externally, then refresh
    await command(server, { kind: "delete_unit", unitId: rackB, expectedVersion: 1, takesOut: 0 });
    await comeBack();

    // Still shows empty filtered state with Garage (0) option and Clear filters
    expect(cardNames(shown)).toEqual([]);
    expect(shown.textContent).toContain("No units match your current filters.");
    expect([...field("Filter by place").querySelectorAll("option")].map((o) => o.textContent)).toContain("Garage (0)");

    // Clearing collapses filter bar (only 1 unit remains) and moves focus to units heading
    await click(button("Clear filters"));
    expect(cardNames(shown)).toEqual(["Rack A"]);
    expect(shown.querySelector('section[aria-label="Filter and sort units"]')).toBeNull();
    expect(document.activeElement?.tagName).toBe("H2");

    // Re-add second unit, focus Sort units, then delete both units externally -> focus moves safely to Add button
    const rackC = await addUnit("Rack C", { placeId: garage });
    await comeBack();
    const sortSelect = field("Sort units");
    await act(async () => sortSelect.focus());
    expect(document.activeElement).toBe(sortSelect);

    await command(server, { kind: "delete_unit", unitId: rackA, expectedVersion: 1, takesOut: 0 });
    await command(server, { kind: "delete_unit", unitId: rackC, expectedVersion: 1, takesOut: 0 });
    await comeBack();

    expect(shown.textContent).toContain("Nothing here yet.");
    expect(document.activeElement).toBe(button("Add a rack, fridge or bin"));
  });

  it("does not steal focus from Find a bottle during background refresh when filters collapse", async () => {
    const rackA = await addUnit("Rack A", { placeId: kitchen });
    const rackB = await addUnit("Rack B", { placeId: garage });

    const shown = await open();
    const findInput = field("Find a bottle");
    await act(async () => findInput.focus());
    expect(document.activeElement).toBe(findInput);

    await command(server, { kind: "delete_unit", unitId: rackB, expectedVersion: 1, takesOut: 0 });
    await comeBack();

    expect(cardNames(shown)).toEqual(["Rack A"]);
    expect(document.activeElement).toBe(findInput);
    expect(rackA).toBeTruthy();
  });

  it("restores focus to Sort units when resetting a focused place dropdown that disappears while other units remain", async () => {
    await addUnit("Kitchen rack 1", { placeId: kitchen });
    await addUnit("Kitchen rack 2", { placeId: kitchen });
    const garageRack = await addUnit("Garage rack", { placeId: garage });

    const shown = await open();
    const placeSelect = field("Filter by place");
    await act(async () => placeSelect.focus());
    await fill({ "Filter by place": garage });
    expect(cardNames(shown)).toEqual(["Garage rack"]);

    // Delete the only garage unit externally; two kitchen units remain so the filter bar stays mounted.
    await command(server, { kind: "delete_unit", unitId: garageRack, expectedVersion: 1, takesOut: 0 });
    await comeBack();
    await act(async () => field("Filter by place").focus());

    // Choosing "All places" via keyboard unmounts the place dropdown; focus moves to Sort units instead of body.
    await fill({ "Filter by place": "" });
    expect(cardNames(shown)).toEqual(["Kitchen rack 1", "Kitchen rack 2"]);
    expect([...shown.querySelectorAll("label")].map((l) => l.textContent)).not.toContain("Filter by place");
    expect(document.activeElement).toBe(field("Sort units"));
  });

  it("disambiguates distinct places that share the same full path", async () => {
    const shelfA = await server.world.addPlace(server.cellar, "Shelf", kitchen);
    const shelfB = await server.world.addPlace(server.cellar, "Shelf", kitchen);
    await addUnit("North rack", { placeId: shelfA });
    await addUnit("South rack", { placeId: shelfB });

    const shown = await open();
    const options = [...field("Filter by place").querySelectorAll("option")].map((o) => o.textContent);
    expect(options).toEqual([
      "All places (2)",
      "Kitchen / Shelf — North rack (1)",
      "Kitchen / Shelf — South rack (1)",
    ]);

    await fill({ "Filter by place": shelfB });
    expect(cardNames(shown)).toEqual(["South rack"]);
  });
});
