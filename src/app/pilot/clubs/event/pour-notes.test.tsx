import { describe, expect, it, vi } from "vitest";

import { mount } from "@/test/render";

import { alertText, ana, bo, button, comeBack, cy, focused, goTo, holdBack, isRead, noAnswer, press, pressOn, refusal, settle, signIn } from "../clubs-test-helpers";
import { EventScreen } from "./event-screen";
import { eachTastingTest, HOUR } from "./event-test-helpers";

vi.mock("next/navigation", async () => (await import("../clubs-test-helpers")).navigation);
const here = eachTastingTest();

async function open(eventId: string) {
  goTo(`/pilot/clubs/event?id=${eventId}`);
  await mount(<main><EventScreen /></main>);
  await settle();
}
/** A tasting of two wines where Bo and Cy have a seat. It has started. */
async function started(change: Parameters<typeof here.tasting>[0] = {}) {
  const { clubId, eventId } = await here.tasting(change, bo, cy), pours = await here.pour(eventId);
  for (const who of [bo, cy]) await here.server.plan(who, { kind: "answer_event", eventId, coming: true });
  here.server.time.now += 32 * HOUR;
  return { clubId, eventId, pours };
}
const write = (who: string, eventId: string, pourId: string, words: string | null, halfStars: number | null = null) => here.server.plan(who, { kind: "save_note", eventId, pourId, words, halfStars });
const opener = (number: number) => document.querySelector<HTMLElement>(`button[aria-label$="otes about wine ${number}"][aria-expanded]`);
const wine = (number: number) => document.querySelectorAll("ol > li")[number - 1]?.textContent ?? "";
const notes = (number: number) => [...document.querySelectorAll("ol > li")[number - 1].querySelectorAll("ul > li")].map((one) => one.textContent);
const yes = () => [...document.querySelectorAll("button")].findLast((one) => one.textContent === "Delete it");

describe("notes about a wine", () => {
  it("can be opened by people who take part, once it has started", async () => {
    const { eventId } = await here.tasting({ seats: null }, bo, cy);
    await here.pour(eventId);
    await here.server.plan(bo, { kind: "answer_event", eventId, coming: true });
    await open(eventId);
    expect(opener(1)).toBeNull();
    here.server.time.now += 32 * HOUR;
    await comeBack();
    expect([opener(1)?.textContent, opener(1)?.getAttribute("aria-expanded")]).toEqual(["Notes", "false"]);
    for (const who of [cy, null]) {
      await signIn(here.server, who);
      expect(opener(1)).toBeNull();
    }
    await signIn(here.server, ana);
    expect(opener(2)).not.toBeNull();
    expect(here.server.reads).not.toContain("notes");
  });

  it("show what others wrote, and the reader's own to delete", async () => {
    const { eventId, pours: [first] } = await started();
    await write(cy, eventId, first, "Cherries.", 9);
    here.server.time.now += 1000;
    await write(bo, eventId, first, "Smoke.", 7);
    await open(eventId);
    await pressOn(opener(1));
    expect(notes(1).toSorted()).toEqual([expect.stringMatching(/^Cy @cy_test.*Cherries\.Report$/), expect.stringMatching(/^Your note.*Smoke\.Delete it$/)]);
    expect(document.querySelectorAll('[role="img"][aria-label="3.5 of 5 stars"]')).toHaveLength(1);
    await press("Delete it");
    expect(focused()).toBe("Delete your note? It can’t be brought back.");
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    await pressOn(yes());
    expect([alertText() === null, notes(1).length]).toEqual([false, 2]);
    await pressOn(yes());
    expect([focused(), notes(1)]).toEqual(["Your note is deleted.", [expect.stringContaining("Cherries.")]]);
  });

  it("stay the writer's own while the wine is covered", async () => {
    const { eventId, pours: [first] } = await started({ blind: true });
    await write(cy, eventId, first, "It is a Syrah.");
    await open(eventId);
    await pressOn(opener(1));
    expect([wine(1).includes("Notes show once this wine is shown."), wine(1).includes("Syrah")]).toEqual([true, false]);
    await here.server.plan(ana, { kind: "show_wines", eventId, pourIds: [first] });
    await comeBack();
    expect([notes(1).length, wine(1).includes("Syrah")]).toEqual([1, true]);
  });

  it("can still be read after a cancel", async () => {
    const { eventId, pours: [first] } = await started();
    await write(bo, eventId, first, "Mine.");
    await here.server.plan(ana, { kind: "cancel_event", eventId });
    await open(eventId);
    await pressOn(opener(1));
    expect(notes(1)[0].endsWith("Mine.Delete it")).toBe(true);
    await pressOn(opener(2));
    expect(wine(2)).toContain("There are no notes yet.");
  });

  it("are named by their wine for a screen reader", async () => {
    const { eventId, pours: [first] } = await started();
    await write(bo, eventId, first, "Mine.");
    await open(eventId);
    await pressOn(opener(1));
    const named = ["Close the notes", "Notes", "Delete it"].map((text) => button(text)?.getAttribute("aria-label"));
    expect(named).toEqual(["Close the notes about wine 1", "Notes about wine 2", "Delete it: wine 1"]);
  });

  it("offer nothing about a note that has just been deleted, and can be read again without an answer", async () => {
    const { eventId, pours: [first] } = await started();
    await write(bo, eventId, first, "Mine.");
    await open(eventId);
    here.server.nextRead = [noAnswer()];
    await pressOn(opener(1));
    await press("Try again");
    expect(notes(1)).toHaveLength(1);
    const answer = holdBack(isRead("notes"));
    await press("Delete it");
    await pressOn(yes());
    expect(button("Delete it")).toBeUndefined();
    await answer();
    expect([notes(1), wine(1).includes("There are no notes yet.")]).toEqual([[], true]);
  });
});
