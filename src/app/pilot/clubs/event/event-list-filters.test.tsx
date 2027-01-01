import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";

import { ana, bo, crowd, cy, focused, goTo, member, press, pressOn, section, settle, uuid } from "../clubs-test-helpers";
import { EventScreen } from "./event-screen";
import { eachTastingTest, HOUR } from "./event-test-helpers";

vi.mock("next/navigation", async () => (await import("../clubs-test-helpers")).navigation);
const here = eachTastingTest();

async function open(eventId: string) {
  await cleanup();
  goTo(`/pilot/clubs/event?id=${eventId}`);
  await mount(<main><EventScreen /></main>);
  await settle();
}

const come = (who: string, eventId: string) => here.server.plan(who, { kind: "answer_event", eventId, coming: true });
const write = (who: string, eventId: string, pourId: string, words: string | null, halfStars: number | null = null) =>
  here.server.plan(who, { kind: "save_note", eventId, pourId, words, halfStars });
const opener = (number: number) => document.querySelector<HTMLElement>(`button[aria-label$="otes about wine ${number}"][aria-expanded]`);

async function setInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function setSelect(select: HTMLSelectElement, value: string) {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

const searchByLabel = (labelText: string) => {
  const label = [...document.querySelectorAll("label")].find((one) => one.textContent === labelText);
  return label ? document.getElementById(label.getAttribute("for") ?? "") as HTMLInputElement | null : null;
};

const selectByLabel = (labelText: string) => {
  const label = [...document.querySelectorAll("label")].find((one) => one.textContent === labelText);
  return label ? document.getElementById(label.getAttribute("for") ?? "") as HTMLSelectElement | null : null;
};

describe("tasting guests search", () => {
  it("hides guest search below 3 people and filters coming and waiting lists with folded search", async () => {
    here.server.signedIn = ana;
    const elodie = uuid(20);
    const luca = uuid(21);
    here.server.clubs.join({ accountId: elodie, memberId: member(elodie), handle: "elodie_c", displayName: "Élodie Château" });
    here.server.clubs.join({ accountId: luca, memberId: member(luca), handle: "luca_v", displayName: "Luca Vigne" });

    const { eventId } = await here.tasting({ seats: 3 }, bo, cy, elodie, luca);
    await come(bo, eventId);
    await come(cy, eventId);
    await open(eventId);
    expect(searchByLabel("Find someone coming")).toBeNull();

    await come(elodie, eventId);
    await come(luca, eventId);
    await open(eventId);

    const comingSearch = searchByLabel("Find someone coming")!;
    expect(comingSearch).not.toBeNull();
    // Waiting has only 1 person (Luca), so its search stays hidden.
    expect(searchByLabel("Find someone waiting")).toBeNull();

    await setInput(comingSearch, "elodie chateau");
    const goingItems = [...section("Who is coming")!.querySelectorAll("ul")[0].querySelectorAll("li")].map((li) => li.textContent ?? "");
    expect(goingItems).toHaveLength(1);
    expect(goingItems[0]).toContain("Élodie Château");
    expect(section("Who is coming")!.textContent).toContain("Showing 1 of 3 loaded people");

    // Clear restores all 3 coming guests and returns focus to the search input.
    await pressOn(document.querySelector<HTMLElement>('button[aria-label="Clear coming guests search"]'));
    expect(section("Who is coming")!.querySelectorAll("ul")[0].querySelectorAll("li")).toHaveLength(3);
    expect(document.activeElement).toBe(comingSearch);
  });

  it("supports paginated guest search and focuses the newly revealed match", async () => {
    here.server.signedIn = ana;
    const zoe = uuid(99);
    here.server.clubs.join({ accountId: zoe, memberId: member(zoe), handle: "zoe_vintner", displayName: "Zoé Vintner" });
    const { clubId, eventId } = await here.tasting({ seats: null }, zoe);
    await crowd(here.server, clubId, 55);

    for (let n = 10; n < 65; n += 1) {
      here.server.time.now += 1000;
      await come(uuid(n), eventId);
    }
    here.server.time.now += 1000;
    await come(zoe, eventId);

    await open(eventId);
    const comingSearch = searchByLabel("Find someone coming")!;
    await setInput(comingSearch, "zoe vintner");
    expect(section("Who is coming")!.textContent).toContain("Use “Show more people with a seat” below to check more, or clear filters.");

    await press("Show more people with a seat");
    const items = [...section("Who is coming")!.querySelectorAll("ul")[0].querySelectorAll("li")].map((li) => li.textContent ?? "");
    expect(items).toHaveLength(1);
    expect(items[0]).toContain("Zoé Vintner");
    expect(focused()).toContain("Zoé Vintner");
  });
});

describe("tasting pour notes search and star filter", () => {
  it("filters pour notes by folded text and star category, and surfaces off-screen delete errors", async () => {
    const elodie = uuid(20);
    const luca = uuid(21);
    here.server.clubs.join({ accountId: elodie, memberId: member(elodie), handle: "elodie_c", displayName: "Élodie Château" });
    here.server.clubs.join({ accountId: luca, memberId: member(luca), handle: "luca_v", displayName: "Luca Vigne" });

    const { eventId } = await here.tasting({ seats: null }, bo, cy, elodie, luca);
    const [firstPour] = await here.pour(eventId);
    for (const who of [bo, cy, elodie, luca]) await come(who, eventId);
    here.server.time.now += 32 * HOUR;

    await write(bo, eventId, firstPour, "Bright cherry and cedar.", 10);
    await write(cy, eventId, firstPour, "Mineral chalk finish.", null);
    await write(elodie, eventId, firstPour, "Crème brûlée and toasted brioche.", 2);
    await write(luca, eventId, firstPour, "Dried fig and spice.", null);

    await open(eventId);
    await pressOn(opener(1));

    const noteSearch = searchByLabel("Find in notes about wine 1")!;
    const starSelect = selectByLabel("Stars")!;
    expect(noteSearch).not.toBeNull();
    expect(starSelect).not.toBeNull();
    expect([...starSelect.options].map((o) => o.textContent)).toEqual([
      "All notes (4)",
      "With stars (2)",
      "No stars (2)",
    ]);

    const wineNotes = () => [...document.querySelectorAll("ol > li")[0].querySelectorAll("ul > li:not([hidden])")].map((li) => li.textContent ?? "");

    // Folded search matches diacritics in both words and taster name.
    await setInput(noteSearch, "creme elodie");
    expect(wineNotes()).toHaveLength(1);
    expect(wineNotes()[0]).toContain("Crème brûlée");

    // Searching "5 stars" only matches the 5-star note, never the 1-star note.
    await setInput(noteSearch, "5 stars");
    expect(wineNotes()).toHaveLength(1);
    expect(wineNotes()[0]).toContain("Bright cherry");

    await pressOn(document.querySelector<HTMLElement>('button[aria-label="Clear wine 1 notes search"]'));
    expect(document.activeElement).toBe(noteSearch);

    // Star category filter isolates unrated notes.
    await setSelect(starSelect, "unrated");
    expect(wineNotes()).toHaveLength(2);
    expect(wineNotes().every((text) => text.includes("Mineral chalk") || text.includes("Dried fig"))).toBe(true);

    // Reset to all, trigger a delete failure on own note, then filter via Stars select — error stays visible and focus stays on select.
    await setSelect(starSelect, "all");
    here.server.next = [new Response(null, { status: 502 })];
    await press("Delete it");
    await pressOn([...document.querySelectorAll("button")].findLast((btn) => btn.textContent === "Delete it"));
    expect(document.querySelector('[role="alert"]')?.textContent).toBeTruthy();

    starSelect.focus();
    await setSelect(starSelect, "unrated");
    expect(wineNotes()).toHaveLength(2);
    expect(document.querySelector('[role="alert"]')?.textContent).toBeTruthy();
    expect(document.activeElement).toBe(starSelect);
  });

  it("preserves unsent report drafts across filtering and restores visible focus when cancelling a hidden edit", async () => {
    const elodie = uuid(20);
    const luca = uuid(21);
    here.server.clubs.join({ accountId: elodie, memberId: member(elodie), handle: "elodie_c", displayName: "Élodie Château" });
    here.server.clubs.join({ accountId: luca, memberId: member(luca), handle: "luca_v", displayName: "Luca Vigne" });

    const { eventId } = await here.tasting({ seats: null }, bo, cy, elodie, luca);
    const [firstPour] = await here.pour(eventId);
    for (const who of [bo, cy, elodie, luca]) await come(who, eventId);
    here.server.time.now += 32 * HOUR;

    await write(bo, eventId, firstPour, "Bright cherry.", 9);
    await write(cy, eventId, firstPour, "Mineral chalk.", null);
    await write(elodie, eventId, firstPour, "Toasted brioche.", 8);

    await open(eventId);
    await pressOn(opener(1));

    const noteSearch = searchByLabel("Find in notes about wine 1")!;

    // Start an unsent report on Cy's note, close it without sending, filter Cy out completely, then clear search.
    const cyRow = [...document.querySelectorAll("ol > li")[0].querySelectorAll("ul > li")].find((li) => li.textContent?.includes("Mineral chalk"))!;
    await pressOn(cyRow.querySelector<HTMLElement>("button"));
    const reportNote = document.querySelector<HTMLTextAreaElement>('dialog textarea, [role="dialog"] textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(reportNote, "Draft report detail");
      reportNote.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("Not now");

    await setInput(noteSearch, "no-matching-taster");
    expect(document.querySelectorAll("ol > li")[0].querySelectorAll("ul > li:not([hidden])")).toHaveLength(0);

    await pressOn(document.querySelector<HTMLElement>('button[aria-label="Clear wine 1 notes search"]'));
    const cyRowAfter = [...document.querySelectorAll("ol > li")[0].querySelectorAll("ul > li:not([hidden])")].find((li) => li.textContent?.includes("Mineral chalk"))!;
    await pressOn(cyRowAfter.querySelector<HTMLElement>("button"));
    const reportNoteAfter = document.querySelector<HTMLTextAreaElement>('dialog textarea, [role="dialog"] textarea')!;
    expect(reportNoteAfter.value).toBe("Draft report detail");
    await press("Not now");

    // Open Change it on own note, filter own note out, then press Not now — focus returns to the visible search input.
    await press("Change it");
    await setInput(noteSearch, "mineral chalk");
    await press("Not now");
    expect(document.activeElement).toBe(noteSearch);
  });
});
