import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { click, mount } from "@/test/render";

import { alertText, ana, bo, button, goTo, holdBack, isCommand, isRead, noAnswer, press, pressOn, refusal, section, settle, uuid } from "./clubs-test-helpers";
import { ClubsHome } from "./clubs-home";
import { eachTastingTest, HOUR, red, white } from "./event/event-test-helpers";

vi.mock("next/navigation", async () => (await import("./clubs-test-helpers")).navigation);
const here = eachTastingTest();

const TITLE = "Your tasting notes";
const home = async () => { goTo("/pilot/clubs"); await mount(<ClubsHome />); await settle(); };
const notesSection = () => section(TITLE)!;
const noteItems = () => [...notesSection().querySelectorAll("li")];
const searchInput = () => notesSection().querySelector<HTMLInputElement>('input[type="search"]');
const clearSearchButton = () => notesSection().querySelector<HTMLButtonElement>('button[aria-label="Clear notes search"]');
const selectByLabel = (labelText: string) => {
  const label = [...notesSection().querySelectorAll("label")].find((l) => l.textContent === labelText);
  return label ? notesSection().querySelector<HTMLSelectElement>(`#${CSS.escape(label.htmlFor)}`) : null;
};
const confirmDelete = () => pressOn(document.querySelector<HTMLElement>('[role="group"] button[data-tone="danger"]'));
const notesHeading = () => notesSection().querySelector("h3")?.textContent ?? null;

async function typeSearch(value: string) {
  await act(async () => {
    const input = searchInput()!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function chooseSelect(labelText: string, value: string) {
  await act(async () => {
    const select = selectByLabel(labelText)!;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("MyNotes search, rating filter, and sorting", () => {
  it("hides controls when fewer than 2 notes are loaded", async () => {
    const { eventId } = await here.tasting({}, bo);
    const [firstPour] = await here.pour(eventId);
    await here.server.plan(bo, { kind: "answer_event", eventId, coming: true });
    here.server.time.now += 32 * HOUR;
    await here.server.plan(bo, { kind: "save_note", eventId, pourId: firstPour, words: "Single note.", halfStars: 8 });

    await home();
    await press("Show your notes");
    expect(searchInput()).toBeNull();
    expect(selectByLabel("Filter notes")).toBeNull();
    expect(selectByLabel("Sort notes")).toBeNull();
  });

  it("filters by folded text and rating status, and sorts rated notes ahead of unrated notes", async () => {
    const { eventId } = await here.tasting({}, bo);
    const etoile = { wineId: uuid(53), editionId: null };
    here.server.clubs.addWine({ ...etoile, producer: "Domaine Étoile", name: "Cuvée Réserve", vintage: 2020, style: null });
    await here.server.plan(ana, {
      kind: "save_wines",
      eventId,
      expectedVersion: 1,
      wines: [{ wine: red }, { wine: white }, { wine: etoile }],
    });
    const eventRead = await here.server.clubs.tastingsAs(ana).read({ view: "event", eventId });
    if (!eventRead.ok) throw new Error(eventRead.refusal);
    const [firstPour, secondPour, thirdPour] = eventRead.value.wines.map(({ pourId }) => pourId);
    await here.server.plan(bo, { kind: "answer_event", eventId, coming: true });
    here.server.time.now += 32 * HOUR;

    await here.server.plan(bo, { kind: "save_note", eventId, pourId: firstPour, words: "Tart cherry.", halfStars: 6 });
    here.server.time.now += 1000;
    await here.server.plan(bo, { kind: "save_note", eventId, pourId: secondPour, words: "Unrated impression.", halfStars: null });
    here.server.time.now += 1000;
    await here.server.plan(bo, { kind: "save_note", eventId, pourId: thirdPour, words: "Silky mineral finish.", halfStars: 10 });

    await home();
    await press("Show your notes");

    expect(noteItems()).toHaveLength(3);
    expect([...selectByLabel("Filter notes")!.querySelectorAll("option")].map((o) => o.textContent)).toEqual([
      "All notes (3)",
      "Rated (2)",
      "Unrated (1)",
    ]);

    expect(notesHeading()).toBe("Your notes, latest first");

    // Highest rated puts 5★ (Cuvée Réserve) first, 3★ (Wine 1) second, unrated (Wine 2) last.
    await chooseSelect("Sort notes", "highest");
    expect(notesHeading()).toBe("Your notes, highest rated");
    expect(noteItems().map((li) => li.textContent)).toEqual([
      expect.stringContaining("Silky mineral finish."),
      expect.stringContaining("Tart cherry."),
      expect.stringContaining("Unrated impression."),
    ]);

    // Lowest rated puts 3★ first, 5★ second, unrated still last.
    await chooseSelect("Sort notes", "lowest");
    expect(notesHeading()).toBe("Your notes, lowest rated");
    expect(noteItems().map((li) => li.textContent)).toEqual([
      expect.stringContaining("Tart cherry."),
      expect.stringContaining("Silky mineral finish."),
      expect.stringContaining("Unrated impression."),
    ]);

    // Filter to Unrated
    await chooseSelect("Filter notes", "unrated");
    expect(noteItems()).toHaveLength(1);
    expect(noteItems()[0].textContent).toContain("Unrated impression.");

    // Combine with non-matching folded search -> empty state with single Clear filters button
    await typeSearch("etoile cuvee");
    expect(noteItems()).toHaveLength(0);
    expect(notesSection().textContent).toContain("No loaded tasting note matches these filters.");

    await click(button("Clear filters")!);
    expect(notesHeading()).toBe("Your notes, latest first");
    expect(noteItems()).toHaveLength(3);
    expect(document.activeElement).toBe(searchInput());

    // Folded Latin diacritic search matches "Domaine Étoile, Cuvée Réserve"
    await typeSearch("etoile reserve");
    expect(noteItems()).toHaveLength(1);
    expect(noteItems()[0].textContent).toContain("Silky mineral finish.");

    const clearBtn = clearSearchButton()!;
    expect(clearBtn.className).toContain("size-11");
    await click(clearBtn);
    expect(searchInput()!.value).toBe("");
    expect(document.activeElement).toBe(searchInput());
    expect(noteItems()).toHaveLength(3);
  });

  it("hides rating filter and sort when all loaded notes are unrated", async () => {
    const { eventId } = await here.tasting({}, bo);
    const pours = await here.pour(eventId);
    await here.server.plan(bo, { kind: "answer_event", eventId, coming: true });
    here.server.time.now += 32 * HOUR;
    for (const [n, pourId] of pours.entries()) {
      here.server.time.now += 1000;
      await here.server.plan(bo, { kind: "save_note", eventId, pourId, words: `Plain note ${n + 1}.`, halfStars: null });
    }

    await home();
    await press("Show your notes");
    expect(searchInput()).not.toBeNull();
    expect(selectByLabel("Filter notes")).toBeNull();
    expect(selectByLabel("Sort notes")).toBeNull();
  });

  it("surfaces a deletion refusal at section level when the target note is filtered out", async () => {
    const { eventId } = await here.tasting({}, bo);
    const [firstPour, secondPour] = await here.pour(eventId);
    await here.server.plan(bo, { kind: "answer_event", eventId, coming: true });
    here.server.time.now += 32 * HOUR;
    await here.server.plan(bo, { kind: "save_note", eventId, pourId: firstPour, words: "Cherry finish.", halfStars: 8 });
    here.server.time.now += 1000;
    await here.server.plan(bo, { kind: "save_note", eventId, pourId: secondPour, words: "Plain note.", halfStars: null });

    await home();
    await press("Show your notes");

    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    const releaseDelete = holdBack(isCommand, 1);
    await press("Delete it");
    await confirmDelete();

    // Filter out the unrated note (Wine 2, first in latest-first order) while delete is still in flight.
    const filterSelect = selectByLabel("Filter notes")!;
    await act(async () => { filterSelect.focus(); });
    await chooseSelect("Filter notes", "rated");
    expect(noteItems()).toHaveLength(1);
    expect(noteItems()[0].textContent).toContain("Cherry finish.");

    await releaseDelete();
    expect(alertText()).not.toBeNull();
    expect(notesSection().querySelectorAll('li [role="alert"]')).toHaveLength(0);
    expect(notesSection().querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(document.activeElement).toBe(filterSelect);
  });

  it("hides Sort notes and resets sort order when the last rated note is deleted", async () => {
    const { eventId } = await here.tasting({}, bo);
    const etoile = { wineId: uuid(54), editionId: null };
    here.server.clubs.addWine({ ...etoile, producer: "Domaine Étoile", name: "Blanc", vintage: 2021, style: null });
    await here.server.plan(ana, {
      kind: "save_wines",
      eventId,
      expectedVersion: 1,
      wines: [{ wine: red }, { wine: white }, { wine: etoile }],
    });
    const eventRead = await here.server.clubs.tastingsAs(ana).read({ view: "event", eventId });
    if (!eventRead.ok) throw new Error(eventRead.refusal);
    const [firstPour, secondPour, thirdPour] = eventRead.value.wines.map(({ pourId }) => pourId);
    await here.server.plan(bo, { kind: "answer_event", eventId, coming: true });
    here.server.time.now += 32 * HOUR;
    await here.server.plan(bo, { kind: "save_note", eventId, pourId: firstPour, words: "Only rated note.", halfStars: 9 });
    here.server.time.now += 1000;
    await here.server.plan(bo, { kind: "save_note", eventId, pourId: secondPour, words: "Unrated one.", halfStars: null });
    here.server.time.now += 1000;
    await here.server.plan(bo, { kind: "save_note", eventId, pourId: thirdPour, words: "Unrated two.", halfStars: null });

    await home();
    await press("Show your notes");

    await chooseSelect("Sort notes", "highest");
    expect(notesHeading()).toBe("Your notes, highest rated");
    expect(noteItems()[0].textContent).toContain("Only rated note.");

    // Delete the only rated note (first item while sorted highest-rated).
    await press("Delete it");
    await confirmDelete();

    expect(selectByLabel("Sort notes")).toBeNull();
    expect(notesHeading()).toBe("Your notes, latest first");
    expect(noteItems()).toHaveLength(2);
  });

  it("keeps focus on Filter notes when loading more fails while a select is focused", async () => {
    const { eventId } = await here.tasting({}, bo);
    const [firstPour, secondPour] = await here.pour(eventId);
    await here.server.plan(bo, { kind: "answer_event", eventId, coming: true });
    here.server.time.now += 32 * HOUR;
    await here.server.plan(bo, { kind: "save_note", eventId, pourId: firstPour, words: "Rated note.", halfStars: 8 });
    here.server.time.now += 1000;
    await here.server.plan(bo, { kind: "save_note", eventId, pourId: secondPour, words: "Unrated note.", halfStars: null });

    const realRead = await here.server.clubs.tastingsAs(bo).read({ view: "my_notes" });
    if (!realRead.ok) throw new Error(realRead.refusal);

    await home();
    here.server.nextRead = [
      Response.json({ version: 1, accountId: bo, view: "my_notes", body: { rows: realRead.value.rows, next: "page-2" } }),
      noAnswer(),
    ];
    await press("Show your notes");

    const releaseMore = holdBack(isRead("my_notes"), 1);
    await press("Show more of your notes");

    const filterSelect = selectByLabel("Filter notes")!;
    await act(async () => { filterSelect.focus(); });
    await releaseMore();

    expect(notesSection().querySelector('[role="alert"]')).not.toBeNull();
    expect(document.activeElement).toBe(filterSelect);

    // Tabbing outside the filter bar afterward must not retroactively yank focus back onto the error banner.
    const firstWineLink = notesSection().querySelector<HTMLAnchorElement>("li a")!;
    await act(async () => { firstWineLink.focus(); });
    await settle();
    expect(document.activeElement).toBe(firstWineLink);
  });
});
