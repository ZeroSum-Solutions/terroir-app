import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, mount } from "@/test/render";
import { foldReviewText } from "./review-filters";
import { ana, bo, button, pretendReviews, press, section, settle, stars, uuid, v2018, v2019, wine, type Server } from "./reviews.test-helper";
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

const reviewsSection = (page: Element) => section(page, "Reviews")!;
const searchInput = (page: Element) => reviewsSection(page).querySelector<HTMLInputElement>('input[type="search"]');
const clearSearchButton = (page: Element) => reviewsSection(page).querySelector<HTMLButtonElement>('button[aria-label="Clear review search"]');
const sortSelect = (page: Element) => reviewsSection(page).querySelector<HTMLSelectElement>("select");
const chip = (page: Element, labelStart: string) =>
  [...reviewsSection(page).querySelectorAll<HTMLButtonElement>('[aria-label="Filter loaded reviews"] button')]
    .find((node) => node.textContent?.startsWith(labelStart));
const reviewItems = (page: Element) => [...reviewsSection(page).querySelectorAll("ul > li")];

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

describe("wine review sorting, note filter, and folded search", () => {
  it("sorts loaded reviews by highest and lowest rating, filters to reviews with tasting notes, and searches with folded Latin text", async () => {
    const carl = uuid(20), dora = uuid(21);
    server.reviews.join({ accountId: carl, memberId: uuid(22), handle: "carl_wine", displayName: "Carl" });
    server.reviews.join({ accountId: dora, memberId: uuid(23), handle: "dora_wine", displayName: "Dora" });
    await server.write(bo, stars(6, { text: "Tart cherry and cedar", editionId: v2018 }));
    await server.write(carl, stars(10, { text: "Silky Cuvée Réserve finish", editionId: v2019 }));
    await server.write(dora, stars(8));

    const page = await open();
    const live = reviewsSection(page).querySelector('[aria-live="polite"]')!;
    expect(live.textContent).toBe("");
    expect(chip(page, "All")!.textContent).toBe("All (3)");
    expect(chip(page, "With notes")!.textContent).toBe("With notes (2)");
    expect(chip(page, "All")!.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(chip(page, "With notes")!.querySelector('svg[aria-hidden="true"]')).toBeNull();

    await chooseSort(page, "highest");
    expect(reviewItems(page)[0].textContent).toContain("Silky Cuvée Réserve finish");
    expect(reviewItems(page)[2].textContent).toContain("Tart cherry and cedar");
    expect(live.textContent).toBe("Showing 3 of 3 loaded reviews");

    await chooseSort(page, "lowest");
    expect(reviewItems(page)[0].textContent).toContain("Tart cherry and cedar");
    expect(reviewItems(page)[2].textContent).toContain("Silky Cuvée Réserve finish");

    await act(async () => chip(page, "With notes")!.click());
    expect(reviewItems(page)).toHaveLength(2);
    expect(live.textContent).toBe("Showing 2 of 3 loaded reviews");

    await typeSearch(page, "cuvee 2019");
    expect(reviewItems(page)).toHaveLength(1);
    expect(reviewItems(page)[0].textContent).toContain("Silky Cuvée Réserve finish");

    const clearSearch = clearSearchButton(page)!;
    expect(clearSearch.className).toContain("size-11");
    expect(clearSearch.closest("label")).toBeNull();
    await act(async () => clearSearch.click());
    expect(searchInput(page)!.value).toBe("");
    expect(reviewItems(page)).toHaveLength(2);
    expect(document.activeElement).toBe(searchInput(page));

    await press(reviewsSection(page), "Clear filters");
    expect(reviewItems(page)).toHaveLength(3);
    expect(sortSelect(page)!.value).toBe("recent");
    expect(chip(page, "All")!.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(searchInput(page));
  });

  it("hides the With notes chip when every loaded review has notes", async () => {
    const carl = uuid(30);
    server.reviews.join({ accountId: carl, memberId: uuid(31), handle: "carl_notes", displayName: "Carl" });
    await server.write(bo, stars(8, { text: "Bright citrus" }));
    await server.write(carl, stars(9, { text: "Long mineral finish" }));

    const page = await open();
    expect(searchInput(page)).not.toBeNull();
    expect(chip(page, "With notes")).toBeUndefined();
  });

  it("keeps focus on Show more reviews when a filtered page adds no matches and older pages remain", async () => {
    for (let n = 0; n < 45; n += 1) {
      const accountId = uuid(400 + n);
      server.reviews.join({ accountId, memberId: uuid(500 + n), handle: `taster_${n}`, displayName: `Taster ${n}` });
      await server.write(accountId, stars(8, { text: n === 0 ? "Rare Barolo truffle note" : `Plain note ${n}` }));
    }

    const page = await open();
    await typeSearch(page, "truffle");
    expect(reviewItems(page)).toHaveLength(0);
    expect(reviewsSection(page).textContent).toContain("Show more reviews to check older ones");

    // Page 2 has 0 truffle matches and page 3 remains -> focus stays on Show more reviews.
    await press(reviewsSection(page), "Show more reviews");
    expect(reviewItems(page)).toHaveLength(0);
    expect(document.activeElement).toBe(button(reviewsSection(page), "Show more reviews"));

    // Page 3 contains the truffle review -> focus moves to the newly revealed matching row.
    await press(reviewsSection(page), "Show more reviews");
    expect(reviewItems(page)).toHaveLength(1);
    expect(document.activeElement).toBe(reviewItems(page)[0]);
  });

  it("folds Latin diacritics and Greek sigma while preserving distinct non-Latin marks", () => {
    expect(foldReviewText("Cuvée Réserve")).toBe("cuvee reserve");
    expect(foldReviewText("ΜΟΣΧΟΦΙΛΕΡΟ")).toContain(foldReviewText("ΜΟΣ"));
    expect(foldReviewText("ガーデン".normalize("NFD"))).toBe(foldReviewText("ガーデン"));
    expect(foldReviewText("किला")).not.toBe(foldReviewText("काला"));
    expect(foldReviewText("ガ")).not.toBe(foldReviewText("カ"));
  });

  it("matches the vintage year even on vintage-scoped lists and keeps Clear filters visible if a refresh empties the list", async () => {
    const carl = uuid(50);
    server.reviews.join({ accountId: carl, memberId: uuid(51), handle: "carl_scoped", displayName: "Carl" });
    const first = await server.write(bo, stars(8, { text: "Bright fruit", editionId: v2018 }));
    const second = await server.write(carl, stars(9, { text: "Deep spice", editionId: v2018 }));
    if (first.kind !== "write_review" || second.kind !== "write_review") throw new Error("Expected write_review receipts");

    const page = await open(ana, v2018);
    expect(searchInput(page)!.placeholder).toBe("Tasting notes or reviewer");
    await typeSearch(page, "2018");
    expect(reviewItems(page)).toHaveLength(2);

    // Delete both reviews via the public command before a visibility refresh while search is still active.
    await server.write(bo, { kind: "delete_review", reviewId: first.reviewId });
    await server.write(carl, { kind: "delete_review", reviewId: second.reviewId });
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
    await settle();

    expect(reviewItems(page)).toHaveLength(0);
    expect(button(reviewsSection(page), "Clear filters")).toBeTruthy();
    await press(reviewsSection(page), "Clear filters");
    expect(searchInput(page)).toBeNull();
  });

  it("scrolls newly loaded top-sorted reviews into view without preventScroll", async () => {
    for (let n = 0; n < 22; n += 1) {
      const accountId = uuid(600 + n);
      server.reviews.join({ accountId, memberId: uuid(700 + n), handle: `sorter_${n}`, displayName: `Sorter ${n}` });
      // Oldest review (n === 0) has the highest rating so it sorts to index 0 when page 2 arrives.
      await server.write(accountId, stars(n === 0 ? 10 : 6, { text: `Sorted review ${n}` }));
    }

    const page = await open();
    await chooseSort(page, "highest");
    const focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
    await press(reviewsSection(page), "Show more reviews");

    expect(reviewItems(page)[0].textContent).toContain("Sorted review 0");
    expect(document.activeElement).toBe(reviewItems(page)[0]);
    expect(focusSpy).toHaveBeenCalledWith();
  });
});
