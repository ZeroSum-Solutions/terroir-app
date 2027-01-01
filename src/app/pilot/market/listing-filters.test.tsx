// @vitest-environment happy-dom
import { act } from "react";
import { describe, expect, it } from "vitest";

import { MARKET_PAGE, MARKET_TERMS } from "@/domains/pilot/market/port";
import { click } from "@/test/render";

import { Browse, MyListings } from "./market-lists";
import { agree, back, bea, named, onScreens, press, pretendMarket, run, sam, show, terrasses, uuid, type Server } from "./market-test-helpers";

const brut = { ...terrasses, wineId: uuid(710), editionId: uuid(711), producer: "Maison Modèle", name: "Brut", vintage: "non_vintage" as const };
const riesling = { ...terrasses, wineId: uuid(712), editionId: uuid(713), producer: "Domaine Étoile", name: "Riesling Réserve", vintage: 2021 as const };

async function list(
  server: Server,
  owner = sam,
  wine: typeof terrasses | typeof brut | typeof riesling = terrasses,
  price: { amountMinor: string; currency: "EUR" } | null = { amountMinor: "18000", currency: "EUR" },
) {
  server.time.now += 4 * 60_000;
  const { bottleId } = await server.world.addBottle(owner, { wine });
  const { listingId } = await run(server.world, owner, { kind: "create_listing", bottleId, price, note: null, historyIds: [] });
  return { listingId, bottleId };
}

const rows = (page: Element) => [...page.querySelectorAll("li")];
const names = (page: Element) => rows(page).map((row) => row.querySelector("h2, h3")?.textContent);
const searchInput = (page: Element) => page.querySelector<HTMLInputElement>('input[type="search"]');
const clearSearchButton = (page: Element) => page.querySelector<HTMLButtonElement>('button[aria-label="Clear listing search"]');
const chip = (page: Element, startsWith: string) =>
  [...page.querySelectorAll<HTMLButtonElement>('[role="group"] button')].find((b) => b.textContent?.startsWith(startsWith));

async function typeSearch(page: Element, value: string) {
  await act(async () => {
    const input = searchInput(page)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

onScreens();

describe("Market listing search and filters", () => {
  it("searches Browse listings with folded Latin diacritics and ungrouped amounts, and cross-filters priced vs open-to-offers", async () => {
    const server = await pretendMarket(bea);
    await list(server, sam, terrasses, { amountMinor: "125000", currency: "EUR" });
    await list(server, bea, riesling, null);
    await list(server, sam, brut, { amountMinor: "4500", currency: "EUR" });

    const page = await show(<Browse />);
    expect(names(page)).toEqual(["Brut", "Riesling Réserve", "Les Terrasses"]);
    expect(chip(page, "All")!.textContent).toBe("All (3)");
    expect(chip(page, "With price")!.textContent).toBe("With price (2)");
    expect(chip(page, "Waits for offers")!.textContent).toBe("Waits for offers (1)");
    expect(chip(page, "All")!.querySelector('svg[aria-hidden="true"]')).not.toBeNull();

    // Folded diacritic search matches "Domaine Étoile" / "Riesling Réserve"
    await typeSearch(page, "etoile reserve");
    expect(names(page)).toEqual(["Riesling Réserve"]);
    expect(chip(page, "All")!.textContent).toBe("All (1)");
    expect(chip(page, "With price")!.textContent).toBe("With price (0)");
    expect(chip(page, "Waits for offers")!.textContent).toBe("Waits for offers (1)");

    // Clear search button restores focus to search input
    const clearBtn = clearSearchButton(page)!;
    expect(clearBtn.className).toContain("size-11");
    await click(clearBtn);
    expect(searchInput(page)!.value).toBe("");
    expect(document.activeElement).toBe(searchInput(page));
    expect(names(page)).toEqual(["Brut", "Riesling Réserve", "Les Terrasses"]);

    // Ungrouped amount search matches EUR 1,250.00
    await typeSearch(page, "1250");
    expect(names(page)).toEqual(["Les Terrasses"]);
    await click(clearSearchButton(page)!);

    // Filter to Waits for offers, then combine with non-matching search for empty state
    await click(chip(page, "Waits for offers")!);
    expect(names(page)).toEqual(["Riesling Réserve"]);
    await typeSearch(page, "Brut");
    expect(names(page)).toEqual([]);
    expect(page.textContent).toContain("No loaded listing matches these filters.");

    await click(named(page, "Clear filters"));
    expect(names(page)).toEqual(["Brut", "Riesling Réserve", "Les Terrasses"]);
    expect(document.activeElement).toBe(searchInput(page));
  });

  it("keeps focus on Show earlier listings when a filtered Browse page adds no matches and older pages remain", async () => {
    const server = await pretendMarket(bea);
    await list(server, sam, riesling);
    for (let i = 0; i < MARKET_PAGE * 2; i += 1) await list(server, sam, terrasses);

    const page = await show(<Browse />);
    await typeSearch(page, "Riesling");
    expect(rows(page)).toHaveLength(0);
    expect(page.textContent).toContain("Show earlier listings to check older ones");

    // Page 2 has 0 matches and page 3 remains -> focus stays on Show earlier listings
    await press(page, "Show earlier listings");
    expect(rows(page)).toHaveLength(0);
    expect(document.activeElement).toBe(named(page, "Show earlier listings"));

    // Page 3 reveals Riesling -> focus moves to the newly revealed matching row
    await press(page, "Show earlier listings");
    expect(names(page)).toEqual(["Riesling Réserve"]);
    expect(document.activeElement).toBe(rows(page)[0]);
  });

  it("filters MyListings by status and waiting activity with cross-filtered counts", async () => {
    const server = await pretendMarket(sam);
    const ended = await list(server, sam, terrasses);
    await run(server.world, sam, { kind: "end_listing", listingId: ended.listingId, outcome: "taken_down" });
    const agreed = await list(server, sam, brut);
    await agree({ server, listingId: agreed.listingId });
    const open = await list(server, sam, riesling);
    const { enquiryId } = await run(server.world, bea, { kind: "enquire", listingId: open.listingId, words: "Available?" });
    await run(server.world, bea, { kind: "make_offer", enquiryId, seenVersion: 1, price: { amountMinor: "14000", currency: "EUR" }, terms: MARKET_TERMS.version });

    const page = await show(<MyListings />);
    expect(names(page)).toEqual(["Riesling Réserve", "Brut", "Les Terrasses"]);
    expect(chip(page, "All")!.textContent).toBe("All (3)");
    expect(chip(page, "Questions & offers")!.textContent).toBe("Questions & offers (2)");
    expect(chip(page, "On show")!.textContent).toBe("On show (1)");
    expect(chip(page, "Agreed")!.textContent).toBe("Agreed (1)");
    expect(chip(page, "Off show")!.textContent).toBe("Off show (1)");

    await click(chip(page, "Questions & offers")!);
    expect(names(page)).toEqual(["Riesling Réserve", "Brut"]);

    await click(chip(page, "Off show")!);
    expect(names(page)).toEqual(["Les Terrasses"]);

    await click(chip(page, "Agreed")!);
    expect(names(page)).toEqual(["Brut"]);

    // Restore focus to search input when clearing filters
    await click(named(page, "Clear filters"));
    expect(names(page)).toEqual(["Riesling Réserve", "Brut", "Les Terrasses"]);
    expect(document.activeElement).toBe(searchInput(page));
  });

  it("restores focus to search input when a focused chip group disappears after refresh", async () => {
    const server = await pretendMarket(bea);
    await list(server, sam, terrasses, { amountMinor: "18000", currency: "EUR" });
    await list(server, sam, brut, { amountMinor: "9000", currency: "EUR" });
    const unpriced = await list(server, sam, riesling, null);

    const page = await show(<Browse />);
    const offersChip = chip(page, "Waits for offers")!;
    await click(offersChip);
    expect(names(page)).toEqual(["Riesling Réserve"]);

    // Seller ends the only unpriced listing, then viewer refreshes -> chip group stays while active, then collapses on clicking All
    await run(server.world, sam, { kind: "end_listing", listingId: unpriced.listingId, outcome: "taken_down" });
    await back();
    expect(names(page)).toEqual([]);

    const allChip = chip(page, "All")!;
    allChip.focus();
    await click(allChip);
    expect(chip(page, "Waits for offers")).toBeUndefined();
    expect(names(page)).toEqual(["Brut", "Les Terrasses"]);
    expect(document.activeElement).toBe(searchInput(page));
  });

  it("classifies open listings whose wine page was taken away as Off show rather than On show", async () => {
    const server = await pretendMarket(sam);
    await list(server, sam, terrasses);
    await list(server, sam, brut);
    await server.world.hide("wine_page", terrasses.wineId);

    const page = await show(<MyListings />);
    expect(chip(page, "On show")!.textContent).toBe("On show (1)");
    expect(chip(page, "Off show")!.textContent).toBe("Off show (1)");

    await click(chip(page, "On show")!);
    expect(names(page)).toEqual(["Brut"]);

    await click(chip(page, "Off show")!);
    expect(names(page)).toEqual(["A bottle without a wine page"]);
  });

  it("points to Try again instead of Show earlier listings when loading an older page fails", async () => {
    const server = await pretendMarket(bea);
    await list(server, sam, riesling);
    for (let i = 0; i < MARKET_PAGE; i += 1) await list(server, sam, terrasses);

    const page = await show(<Browse />);
    await typeSearch(page, "Riesling");
    expect(page.textContent).toContain("Show earlier listings to check older ones");

    server.nextRead = ["lost"];
    await press(page, "Show earlier listings");
    expect(page.textContent).toContain("Try again below to load earlier ones");
    expect(page.textContent).not.toContain("Show earlier listings to check older ones");
  });
});
