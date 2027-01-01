import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, mount } from "@/test/render";
import { ana, bo, button, cost, pretendReviews, press, section, settle, uuid, v2018, v2019, wine, type Server } from "./reviews.test-helper";
import { WinePanel } from "./wine-panel";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));

let server: Server;
beforeEach(() => { server = pretendReviews(); });
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});

async function open(accountId: string | null = ana, editionId: string | null = null) {
  server.signedIn = accountId;
  const page = await mount(<WinePanel wineId={wine} editionId={editionId} accountId={accountId} />);
  await settle();
  return page;
}

const pricesSection = (page: Element) => section(page, "Prices")!;
const detailsEl = (page: Element) => pricesSection(page).querySelector<HTMLDetailsElement>("details");
const searchInput = (page: Element) => pricesSection(page).querySelector<HTMLInputElement>('input[type="search"]');
const clearSearchButton = (page: Element) => pricesSection(page).querySelector<HTMLButtonElement>('button[aria-label="Clear price search"]');
const sortSelect = (page: Element) => pricesSection(page).querySelector<HTMLSelectElement>("select");
const currencyChip = (page: Element, labelStart: string) =>
  [...pricesSection(page).querySelectorAll<HTMLButtonElement>('[aria-label="Filter loaded prices by currency"] button')]
    .find((node) => node.textContent?.startsWith(labelStart));
const priceItems = (page: Element) => [...pricesSection(page).querySelectorAll("details ul > li")];

async function openDetails(page: Element) {
  await act(async () => {
    const summary = detailsEl(page)?.querySelector("summary");
    summary?.click();
  });
}

async function typeSearch(page: Element, value: string) {
  await act(async () => {
    const input = searchInput(page)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function chooseSort(page: Element, value: string) {
  await act(async () => {
    const select = sortSelect(page)!;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("wine price search, currency filters, and currency-safe sorting", () => {
  it("hides filters when fewer than 2 prices are loaded, and supports exact price sorting when all loaded prices share one currency", async () => {
    await server.write(bo, cost("4200", { editionId: v2018, shop: "Cave du Nord" }));
    const onePage = await open();
    expect(searchInput(onePage)).toBeNull();
    await cleanup();

    await server.write(uuid(3), cost("3950", { editionId: v2019, shop: "Épicerie Fine" }));
    await server.write(uuid(4), cost("12500", { editionId: v2018, shop: "Grand Cru Shop" }));

    const page = await open();
    await openDetails(page);

    // Single currency (EUR) -> currency chips hidden, sort immediately available.
    expect(currencyChip(page, "All")).toBeUndefined();
    expect(sortSelect(page)).not.toBeNull();

    await chooseSort(page, "lowest");
    expect(priceItems(page).map((li) => li.textContent)).toEqual([
      expect.stringContaining("EUR 39.50"),
      expect.stringContaining("EUR 42.00"),
      expect.stringContaining("EUR 125.00"),
    ]);

    await chooseSort(page, "highest");
    expect(priceItems(page).map((li) => li.textContent)).toEqual([
      expect.stringContaining("EUR 125.00"),
      expect.stringContaining("EUR 42.00"),
      expect.stringContaining("EUR 39.50"),
    ]);

    // Folded Latin diacritic + vintage search matches "Épicerie Fine" and 2019.
    await typeSearch(page, "epicerie 2019");
    expect(priceItems(page)).toHaveLength(1);
    expect(priceItems(page)[0].textContent).toContain("Épicerie Fine");

    const clearBtn = clearSearchButton(page)!;
    expect(clearBtn.className).toContain("size-11");
    await act(async () => clearBtn.click());
    expect(searchInput(page)!.value).toBe("");
    expect(document.activeElement).toBe(searchInput(page));
    expect(priceItems(page)).toHaveLength(3);
  });

  it("gates price sorting behind a single currency when multiple currencies exist and cross-filters currency counts", async () => {
    await server.write(bo, cost("4200", { editionId: v2018, shop: "Paris Cellars", price: { amountMinor: "4200", currency: "EUR" } }));
    await server.write(uuid(3), cost("3800", { editionId: v2018, shop: "Lyon Wines", price: { amountMinor: "3800", currency: "EUR" } }));
    await server.write(uuid(4), cost("5000", { editionId: v2018, shop: "Paris Market", price: { amountMinor: "5000", currency: "USD" } }));

    const page = await open();
    await openDetails(page);

    // Multiple currencies -> currency chips shown, price sort withheld until one currency is picked.
    expect(currencyChip(page, "All")!.textContent).toBe("All (3)");
    expect(currencyChip(page, "EUR")!.textContent).toBe("EUR (2)");
    expect(currencyChip(page, "USD")!.textContent).toBe("USD (1)");
    expect(currencyChip(page, "All")!.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(sortSelect(page)).toBeNull();
    expect(pricesSection(page).textContent).toContain("Choose a currency to sort by price.");

    // Cross-filtered counts update with search ("Paris" matches 1 EUR + 1 USD).
    await typeSearch(page, "paris");
    expect(currencyChip(page, "All")!.textContent).toBe("All (2)");
    expect(currencyChip(page, "EUR")!.textContent).toBe("EUR (1)");
    expect(currencyChip(page, "USD")!.textContent).toBe("USD (1)");

    await act(async () => clearSearchButton(page)!.click());

    // Selecting EUR unlocks price sort.
    await act(async () => currencyChip(page, "EUR")!.click());
    expect(priceItems(page)).toHaveLength(2);
    expect(sortSelect(page)).not.toBeNull();

    await chooseSort(page, "lowest");
    expect(priceItems(page).map((li) => li.textContent)).toEqual([
      expect.stringContaining("EUR 38.00"),
      expect.stringContaining("EUR 42.00"),
    ]);

    // Switching back to All hides price sort and resets order.
    await act(async () => currencyChip(page, "All")!.click());
    expect(sortSelect(page)).toBeNull();
    expect(priceItems(page)).toHaveLength(3);
  });

  it("keeps focus on Show more prices when an older filtered page adds no matches and scrolls sorted matches into view", async () => {
    for (let n = 0; n < 45; n += 1) {
      const accountId = uuid(700 + n);
      server.reviews.join({ accountId, memberId: uuid(800 + n), handle: `buyer_${n}`, displayName: `Buyer ${n}` });
      const day = `2026-11-${String(1 + (n % 28)).padStart(2, "0")}`;
      await server.write(accountId, cost(n === 0 ? "1900" : "5500", {
        editionId: v2018,
        shop: n === 0 ? "Hidden Gem Cellar" : `Shop ${n}`,
        seenOn: n === 0 ? "2025-01-01" : day,
      }));
    }

    const page = await open();
    await openDetails(page);

    await typeSearch(page, "Hidden Gem");
    expect(priceItems(page)).toHaveLength(0);
    expect(pricesSection(page).textContent).toContain("Show more prices to check older ones");

    // Page 2 has 0 matches and page 3 remains -> focus stays on Show more prices.
    await press(pricesSection(page), "Show more prices");
    expect(priceItems(page)).toHaveLength(0);
    expect(document.activeElement).toBe(button(pricesSection(page), "Show more prices"));

    // Page 3 reveals the match -> focus moves to the matching row.
    await press(pricesSection(page), "Show more prices");
    expect(priceItems(page)).toHaveLength(1);
    expect(document.activeElement).toBe(priceItems(page)[0]);
  });

  it("keeps Clear filters visible if a refresh empties the list while filtered and restores focus safely", async () => {
    const first = await server.write(bo, cost("3900", { editionId: v2018, shop: "Corner Wine" }));
    const second = await server.write(uuid(3), cost("4400", { editionId: v2018, shop: "Cellar Door" }));
    if (first.kind !== "add_price" || second.kind !== "add_price") throw new Error("Expected add_price receipts");

    const page = await open(ana, v2018);
    await openDetails(page);
    expect(searchInput(page)!.placeholder).toBe("Shop or amount");

    await typeSearch(page, "Corner");
    expect(priceItems(page)).toHaveLength(1);

    // Delete both prices externally and refresh.
    await server.write(bo, { kind: "delete_price", priceId: first.priceId });
    await server.write(uuid(3), { kind: "delete_price", priceId: second.priceId });
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
    await settle();

    expect(priceItems(page)).toHaveLength(0);
    expect(button(pricesSection(page), "Clear filters")).toBeTruthy();

    await press(pricesSection(page), "Clear filters");
    expect(detailsEl(page)).toBeNull();
    expect(document.activeElement).toBe(pricesSection(page).querySelector("h2"));
  });

  it("keeps a manually opened disclosure open when clearing the only active filter and matches ungrouped amounts", async () => {
    await server.write(bo, cost("125000", { editionId: v2018, shop: "Cellar Vault" }));
    await server.write(uuid(3), cost("4200", { editionId: v2018, shop: "Corner Shop" }));

    const page = await open();
    expect(detailsEl(page)!.open).toBe(false);
    await openDetails(page);
    expect(detailsEl(page)!.open).toBe(true);

    // Searching without thousands separator matches EUR 1,250.00.
    await typeSearch(page, "1250");
    expect(priceItems(page)).toHaveLength(1);
    expect(priceItems(page)[0].textContent).toContain("EUR 1,250.00");

    // Clearing the only active filter keeps the disclosure open and restores focus to the search field.
    await act(async () => clearSearchButton(page)!.click());
    expect(detailsEl(page)!.open).toBe(true);
    expect(priceItems(page)).toHaveLength(2);
    expect(document.activeElement).toBe(searchInput(page));
  });
});
