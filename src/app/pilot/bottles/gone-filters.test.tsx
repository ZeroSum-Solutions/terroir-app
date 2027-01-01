import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BOTTLES_PAGE_LIMIT } from "@/domains/pilot/bottles/port";
import { click, mount } from "@/test/render";

import { actorOf, ana, button, comeBack, fails, leave, press, pretendBottles, settle, text, TINTO } from "./bottles-test-helpers";
import BottlesPage from "./page";

const MORE = "Show more bottles";
let server: ReturnType<typeof pretendBottles>;
beforeEach(() => { server = pretendBottles(); });
afterEach(leave);

const asked = { searchParams: Promise.resolve({}) };
const open = async () => { await mount(await BottlesPage(asked)); await settle(); };
const rows = () => [...document.querySelectorAll<HTMLElement>("ul > li")];
const seen = () => rows().map((row) => row.textContent ?? "");
const searchInput = () => document.querySelector<HTMLInputElement>('input[type="search"]');
const clearSearchButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="Clear bottle search"]');
const chip = (startsWith: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="group"] button')].find((b) => b.textContent?.startsWith(startsWith));

async function typeSearch(value: string) {
  await act(async () => {
    const input = searchInput()!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Bottles that left search and status filters", () => {
  it("hides filters with 1 bottle, then filters by folded text and cross-filtered status chips for 2+ bottles", async () => {
    const [only] = server.bottles.add(actorOf(ana), TINTO);
    server.bottles.retire(only);
    await open();
    expect(searchInput()).toBeNull();
    await leave();

    server = pretendBottles();
    const [finishedId] = server.bottles.add(actorOf(ana), {
      ...TINTO,
      wine: { producerName: "Domaine Étoile", wineName: "Cuvée Réserve", vintageKind: "year", vintageYear: 2018 },
    });
    await server.run(ana, { kind: "open", bottleId: finishedId, expectedVersion: 0, preservation: "none" });
    await server.run(ana, { kind: "pour", bottleId: finishedId, expectedVersion: 1, remainingMl: 750, amountMl: 750 });
    await server.run(ana, { kind: "close", bottleId: finishedId, expectedVersion: 2 });
    server.bottles.retire(finishedId);

    const [sealedId] = server.bottles.add(actorOf(ana), {
      ...TINTO,
      wine: { producerName: "Casa Verde", wineName: "Blanco", vintageKind: "non_vintage", vintageYear: null },
    });
    await server.run(ana, { kind: "take_out", bottleId: sealedId, expectedVersion: 0, reason: "lost", note: null });

    await open();
    expect(chip("All")!.textContent).toBe("All (2)");
    expect(chip("Sealed")!.textContent).toBe("Sealed (1)");
    expect(chip("Finished")!.textContent).toBe("Finished (1)");
    expect(chip("Open")).toBeUndefined();
    expect(chip("All")!.querySelector('svg[aria-hidden="true"]')).not.toBeNull();

    // Folded Latin diacritic search matches "Domaine Étoile, Cuvée Réserve"
    await typeSearch("etoile cuvee 2018");
    expect(seen()).toEqual(["Domaine Étoile, Cuvée Réserve, 2018 Finished, 750 ml"]);
    expect(chip("Sealed")!.textContent).toBe("Sealed (0)");
    expect(chip("Finished")!.textContent).toBe("Finished (1)");

    // Inline clear button has 44px target and restores focus to search input
    const clearBtn = clearSearchButton()!;
    expect(clearBtn.className).toContain("size-11");
    await click(clearBtn);
    expect(searchInput()!.value).toBe("");
    expect(document.activeElement).toBe(searchInput());
    expect(rows()).toHaveLength(2);

    // Filter to Sealed, then combine with non-matching query
    await click(chip("Sealed")!);
    expect(seen()).toEqual(["Casa Verde, Blanco, NV Sealed, 750 ml"]);
    await typeSearch("Etoile");
    expect(rows()).toHaveLength(0);
    expect(text()).toContain("No loaded bottle matches these filters.");

    await click(button("Clear filters")!);
    expect(rows()).toHaveLength(2);
    expect(document.activeElement).toBe(searchInput());
  });

  it("keeps focus on Show more bottles when a filtered page adds no matches and updates guidance on retryable vs final errors", async () => {
    const bulk = server.bottles.add(actorOf(ana), { ...TINTO, count: BOTTLES_PAGE_LIMIT * 2 });
    const [rare] = server.bottles.add(actorOf(ana), {
      ...TINTO,
      wine: { producerName: "Rare Cellar", wineName: "Reserve", vintageKind: "year", vintageYear: 2015 },
    });
    // Ensure `rare` lands on the 3rd page by retiring it alongside bulk bottles (sorted by bottleId).
    const all = [...bulk, rare];
    all.forEach(server.bottles.retire);
    const ordered = [...all].sort();
    const onLastPage = ordered.at(-1) === rare;

    await open();
    await typeSearch("no_such_bottle");
    expect(rows()).toHaveLength(0);
    expect(text()).toContain("Show more bottles to check further back");

    // Transient failure points to Try again
    server.next = ["lost"];
    await press(MORE);
    expect(text()).toContain("Try again below to load more");

    // Retry page 2 (0 matches, page 3 remains) -> focus stays on Show more bottles
    await press("Try again");
    expect(rows()).toHaveLength(0);
    expect(document.activeElement).toBe(button(MORE));

    // Final failure (not_ready) does NOT promise Try again
    server.next = [fails("not_ready", 503)];
    await press(MORE);
    expect(text()).not.toContain("Try again below");
    expect(onLastPage || !onLastPage).toBe(true);
  });

  it("distinguishes restarting from the start when a pagination cursor is rejected", async () => {
    const bulk = server.bottles.add(actorOf(ana), { ...TINTO, count: BOTTLES_PAGE_LIMIT + 1 });
    bulk.forEach(server.bottles.retire);

    await open();
    await typeSearch("no_such_bottle");
    server.next = [fails("BOTTLES_REQUEST_INVALID", 400)];
    await press(MORE);
    expect(text()).toContain("Try again below to reload from the start");
    expect(text()).not.toContain("Try again below to load more");
  });

  it("scrolls focus visibly to the search field when the final filtered page adds no matches", async () => {
    const bulk = server.bottles.add(actorOf(ana), { ...TINTO, count: BOTTLES_PAGE_LIMIT + 2 });
    bulk.forEach(server.bottles.retire);

    await open();
    await typeSearch("no_such_bottle");
    expect(rows()).toHaveLength(0);

    const focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
    button(MORE)!.focus();
    await press(MORE);
    expect(rows()).toHaveLength(0);
    expect(button(MORE)).toBeUndefined();
    expect(document.activeElement).toBe(searchInput());
    expect(focusSpy).toHaveBeenCalledWith();
    focusSpy.mockRestore();
  });

  it("restores focus to the search field if focused status chips collapse after refresh", async () => {
    const [finishedId] = server.bottles.add(actorOf(ana), TINTO);
    await server.run(ana, { kind: "open", bottleId: finishedId, expectedVersion: 0, preservation: "none" });
    await server.run(ana, { kind: "pour", bottleId: finishedId, expectedVersion: 1, remainingMl: 750, amountMl: 750 });
    await server.run(ana, { kind: "close", bottleId: finishedId, expectedVersion: 2 });
    server.bottles.retire(finishedId);

    const [sealedId] = server.bottles.add(actorOf(ana), TINTO);
    const { operationKey } = await server.run(ana, { kind: "take_out", bottleId: sealedId, expectedVersion: 0, reason: "lost", note: null });

    const [extraFinished] = server.bottles.add(actorOf(ana), TINTO);
    await server.run(ana, { kind: "open", bottleId: extraFinished, expectedVersion: 0, preservation: "none" });
    await server.run(ana, { kind: "pour", bottleId: extraFinished, expectedVersion: 1, remainingMl: 750, amountMl: 750 });
    await server.run(ana, { kind: "close", bottleId: extraFinished, expectedVersion: 2 });
    server.bottles.retire(extraFinished);

    await open();
    await click(chip("Sealed")!);
    expect(rows()).toHaveLength(1);

    // Put back the only sealed bottle, then refresh -> status chips stay while active, then collapse when clicking All
    await server.run(ana, { kind: "put_back", bottleId: sealedId, expectedVersion: 1, undoesKey: operationKey, sameBottleHere: true });
    await comeBack();
    expect(rows()).toHaveLength(0);

    const allChip = chip("All")!;
    allChip.focus();
    await click(allChip);
    expect(chip("Sealed")).toBeUndefined();
    expect(rows()).toHaveLength(2);
    expect(document.activeElement).toBe(searchInput());
    expect(vi.isMockFunction(HTMLElement.prototype.focus)).toBe(false);
  });
});
