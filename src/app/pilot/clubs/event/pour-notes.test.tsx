import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { cleanup, mount } from "@/test/render";

import { alertText, ana, bo, button, comeBack, cy, focused, goTo, holdBack, isCommand, isRead, member, noAnswer, press, pressOn, refusal, said, section, settle, signIn, uuid } from "../clubs-test-helpers";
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
const typed = () => document.querySelector<HTMLTextAreaElement>("form textarea")?.value;
const leave = async () => { let went = true; await act(async () => { went = requestWorkspaceNavigation("/pilot/wines"); }); return went; };
const wine = (number: number) => document.querySelectorAll("ol > li")[number - 1]?.textContent ?? "";
const notes = (number: number) => [...document.querySelectorAll("ol > li")[number - 1].querySelectorAll("ul > li")].map((one) => one.textContent);
function set(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const own = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(own, "value")!.set!.call(field, value);
  return act(async () => { field.dispatchEvent(new Event("input", { bubbles: true })); });
}
const words = (text: string) => set(document.querySelector("form textarea")!, text), stars = (half: number) => set(document.querySelector('form input[type="range"]')!, String(half));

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

  it("are written with words, stars or both, changed and deleted", async () => {
    const { eventId, pours: [first] } = await started();
    await write(cy, eventId, first, "Cherries.", 9);
    await open(eventId);
    await pressOn(opener(1));
    expect(notes(1)).toEqual([expect.stringMatching(/^Cy @cy_test.*Cherries\.Report$/)]);
    await press("Write a note");
    expect((document.activeElement as HTMLInputElement).type).toBe("range");
    await words(" Smoke,\tthen plums. ");
    await press("Save the note");
    expect([focused(), notes(1)[1]]).toEqual(["Your note is saved.", expect.stringMatching(/^Your note.*Smoke, then plums\.Change itDelete it$/)]);
    await press("Change it");
    await words("");
    await stars(7);
    await press("Save the note");
    expect(here.server.sent.at(-1)?.command).toMatchObject({ words: null, halfStars: 7 });
    expect(document.querySelectorAll('[role="img"][aria-label="3.5 of 5 stars"]')).toHaveLength(1);
    await press("Delete it");
    expect(focused()).toBe("Delete your note? It can’t be brought back.");
    await pressOn([...document.querySelectorAll("button")].findLast((one) => one.textContent === "Delete it"));
    expect([focused(), notes(1).length, button("Write a note") === undefined]).toEqual(["Your note is deleted.", 1, false]);
  });

  it("need words or stars, and stars can be taken away again", async () => {
    const { eventId } = await started();
    await open(eventId);
    await pressOn(opener(1));
    await press("Write a note");
    await stars(4);
    await press("No stars");
    await press("Save the note");
    expect([alertText(), here.server.sent]).toEqual(["Write something, or choose how many stars.", []]);
    await words("Bad\u0007bell");
    await press("Save the note");
    expect([alertText(), here.server.sent]).toEqual(["There is a hidden character in this. Paste it as plain text, or type it again.", []]);
    await press("Not now");
    expect([document.querySelector("form textarea"), focused()]).toEqual([null, "Write a note"]);
  });

  it("stay the writer's own while the wine is covered", async () => {
    const { eventId, pours: [first] } = await started({ blind: true });
    await write(cy, eventId, first, "It is a Syrah.");
    await open(eventId);
    await pressOn(opener(1));
    expect(wine(1)).toContain("You can write a note now. Others read it once this wine is shown.");
    await press("Write a note");
    expect(wine(1)).toContain("Only you can read it until an organiser shows this wine.");
    await words("Pepper.");
    await press("Save the note");
    expect([notes(1).length, wine(1).includes("Syrah")]).toEqual([1, false]);
    await here.server.plan(ana, { kind: "show_wines", eventId, pourIds: [first] });
    await comeBack();
    expect([notes(1).length, wine(1).includes("Syrah")]).toEqual([2, true]);
  });

  it("are read but not written after a cancel", async () => {
    const { eventId, pours: [first] } = await started();
    await write(bo, eventId, first, "Mine.");
    await here.server.plan(ana, { kind: "cancel_event", eventId });
    await open(eventId);
    await pressOn(opener(1));
    expect([notes(1)[0].endsWith("Mine.Delete it"), button("Change it")]).toEqual([true, undefined]);
    await pressOn(opener(2));
    expect([wine(2).includes("There are no notes to read yet."), button("Write a note")]).toEqual([true, undefined]);
  });

  it("keep what is typed while they are closed, and hold the way out of the page", async () => {
    const { eventId } = await started();
    await open(eventId);
    await pressOn(opener(1));
    await press("Write a note");
    await words("Half a note");
    expect([await leave(), alertText()]).toEqual([false, "Your note about wine 1 isn’t saved yet. Save it, or press Not now, then leave."]);
    await pressOn(opener(1));
    // The reason must not be in the part that is out of sight.
    expect([document.querySelector('[role="alert"]')?.closest("[hidden]"), alertText()]).toEqual([null, "Your note about wine 1 isn’t saved yet. Open the notes and save it, or press Not now, then leave."]);
    await pressOn(opener(1));
    expect(typed()).toBe("Half a note");
    await press("Not now");
    expect([await leave(), alertText()]).toEqual([true, null]);
  });

  it("have what was typed once the person signed in again", async () => {
    const { eventId } = await started();
    await open(eventId);
    await pressOn(opener(2));
    await press("Write a note");
    await words("Half a note");
    here.server.signedIn = null;
    await comeBack();
    expect([alertText(), typed()]).toEqual(["You were signed out. Sign in again to go on. If you were writing a note, your words are still here.", undefined]);
    await signIn(here.server, bo);
    // Nobody pressed anything, so the keyboard stays where it is.
    expect([typed(), opener(2)?.getAttribute("aria-expanded"), document.activeElement === document.body]).toEqual(["Half a note", "true", true]);
    await press("Save the note");
    expect(notes(2)).toEqual([expect.stringContaining("Half a note")]);
    await press("Change it");
    await words("Another half");
    await signIn(here.server, cy);
    expect([typed(), opener(2)?.getAttribute("aria-expanded")]).toEqual([undefined, "false"]);
  });

  it("give the words back when their wine is taken off the list", async () => {
    const { eventId, pours: [, second] } = await started();
    await open(eventId);
    await pressOn(opener(1));
    await press("Write a note");
    await words("Half a note");
    await stars(7);
    await here.server.plan(ana, { kind: "save_wines", eventId, expectedVersion: 2, wines: [{ pourId: second }] });
    await comeBack();
    const field = section("What you wrote")!.querySelector("textarea")!;
    expect([typed(), field.value, field.readOnly]).toEqual([undefined, "Half a note", true]);
    expect([await leave(), section("What you wrote")!.textContent]).toEqual([false, expect.stringContaining("Your note is still here. Copy it or remove it, then leave.")]);
    expect(section("What you wrote")!.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("3.5 of 5 stars");
    await press("Remove it");
    expect([section("What you wrote"), await leave(), document.activeElement === document.body]).toEqual([undefined, true, false]);
  });

  it("don't lose stars without words in silence either", async () => {
    const { eventId } = await started();
    await open(eventId);
    await pressOn(opener(1));
    await press("Write a note");
    await stars(7);
    await here.server.plan(ana, { kind: "keep_out", eventId, memberId: member(bo), out: true });
    await comeBack();
    const lost = section("What you wrote");
    expect([lost?.querySelector("textarea"), lost?.querySelector('[role="img"]')?.getAttribute("aria-label"), await leave()]).toEqual([null, "3.5 of 5 stars", false]);
  });

  it("give the words back to somebody who is kept out, or can't see the tasting any more", async () => {
    const { clubId, eventId } = await started({ audience: "club" });
    await open(eventId);
    await pressOn(opener(1));
    await press("Write a note");
    await words("Half a note");
    await here.server.plan(ana, { kind: "keep_out", eventId, memberId: member(bo), out: true });
    await comeBack();
    expect([opener(1), section("What you wrote")?.querySelector("textarea")?.value]).toEqual([null, "Half a note"]);
    await here.put(clubId, bo);
    await comeBack();
    expect([document.querySelector("h1")?.textContent, section("What you wrote")?.querySelector("textarea")?.value]).toEqual(["Tasting", "Half a note"]);
  });

  it("don't replace one that was written on another device without saying so", async () => {
    const { eventId, pours: [first] } = await started();
    await open(eventId);
    await pressOn(opener(1));
    await press("Write a note");
    await words("From here.");
    await write(bo, eventId, first, "From my phone.");
    await press("Save the note");
    const warned = "Your note changed on another page or device since you began this. It stands above as it is now. If you save, this one takes its place.";
    expect([here.server.sent, alertText(), notes(1), typed()]).toEqual([[], warned, [expect.stringContaining("From my phone.")], "From here."]);
    expect(focused()).toBe(warned);
    await write(bo, eventId, first, "From my tablet.");
    await press("Save the note");
    // The words are the same as before, so the keyboard goes there again.
    expect([here.server.sent, notes(1), focused()]).toEqual([[], [expect.stringContaining("From my tablet.")], warned]);
    await press("Save the note");
    expect([here.server.sent.length, alertText(), notes(1)]).toEqual([1, null, [expect.stringContaining("From here.")]]);
  });

  it("aren't sent while nobody can tell if there is another one", async () => {
    const { eventId, pours: [first] } = await started();
    await open(eventId);
    await pressOn(opener(1));
    await press("Write a note");
    await words("From here.");
    await write(bo, eventId, first, "From my phone.");
    here.server.nextRead = [noAnswer()];
    await press("Save the note");
    const unchecked = "We couldn’t check if your note changed on another device, so this one isn’t saved yet. Check the connection, then save it again.";
    expect([here.server.sent, alertText(), focused(), typed()]).toEqual([[], unchecked, unchecked, "From here."]);
    // Somebody comes back to the tab while it is being asked, so the list is read again at the same time.
    const answer = holdBack(isRead("notes"), 1);
    await press("Save the note");
    await comeBack();
    await answer();
    expect([here.server.sent, alertText(), notes(1)]).toEqual([[], expect.stringContaining("Your note changed on another page or device"), [expect.stringContaining("From my phone.")]]);
  });

  it.each([["asked about", isRead("notes")], ["sent", isCommand]])("are known as saved by whoever left while one was being %s", async (_when, isOne) => {
    const { eventId } = await started();
    await open(eventId);
    await pressOn(opener(1));
    await press("Write a note");
    await words("Plums.");
    const answer = holdBack(isOne);
    await press("Save the note");
    expect([await leave(), alertText()]).toEqual([false, "Your note about wine 1 is still being sent. Wait for the answer, then leave."]);
    await cleanup();
    await answer();
    await open(eventId);
    expect([here.server.sent.length, typed(), notes(1), await leave(), said()]).toEqual([1, undefined, [expect.stringContaining("Plums.")], true, expect.stringContaining("Your note is saved.")]);
  });

  it("blame no other device for what was sent from here", async () => {
    const { eventId } = await started();
    await open(eventId);
    await pressOn(opener(1));
    await press("Write a note");
    await words("Plums.");
    here.server.next = ["saved but lost"];
    const sent = holdBack(isCommand);
    await press("Save the note");
    const list = holdBack(isRead("notes"));
    await sent();
    await words("Plums and smoke.");
    await list();
    expect([notes(1), typed(), document.querySelector("main")?.textContent?.includes("another page or device")]).toEqual([[expect.stringContaining("Plums.")], "Plums and smoke.", false]);
    await press("Save the note");
    expect(notes(1)).toEqual([expect.stringContaining("Plums and smoke.")]);
  });

  it("are known as saved when only the answer got lost", async () => {
    const { eventId } = await started();
    await open(eventId);
    await pressOn(opener(1));
    await press("Write a note");
    await words("Plums.");
    here.server.next = ["saved but lost"];
    await press("Save the note");
    expect([said(), typed(), alertText(), await leave()]).toEqual([expect.stringContaining("Your note is saved."), undefined, null, true]);
    // The list is from after that, so what it offers is true.
    await press("Change it");
    expect([typed(), alertText()]).toEqual(["Plums.", null]);
  });

  it("say nothing of a check that failed once they are known as saved", async () => {
    const { eventId } = await started();
    await open(eventId);
    await pressOn(opener(1));
    await press("Write a note");
    await words("Plums.");
    here.server.next = ["saved but lost"];
    // The connection goes with the answer, and isn't back yet when they try again.
    const real = fetch;
    let isDown = false;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => { if (isDown) throw new TypeError("Failed to fetch"); isDown = init?.method === "POST"; return real(url, init); });
    await press("Save the note");
    expect(focused()).toContain("so we don’t know if this was saved");
    await press("Save the note");
    expect([focused(), here.server.sent.length]).toEqual(["We still can’t tell if your note was saved. Check the connection, then save it again.", 1]);
    isDown = false;
    await comeBack();
    expect(said()).toContain("Your note is saved.");
    await press("Change it");
    expect([typed(), alertText()]).toEqual(["Plums.", null]);
  });

  it("may be saved already when nothing can be written any more", async () => {
    const { eventId } = await started();
    await open(eventId);
    await pressOn(opener(1));
    await press("Write a note");
    await words("Plums.");
    const answer = holdBack(isCommand);
    await press("Save the note");
    await cleanup();
    await answer();
    await here.server.plan(ana, { kind: "cancel_event", eventId });
    await open(eventId);
    expect(section("What you wrote")?.textContent).toContain("We don’t know if this was saved. If it was, it stands under “Your tasting notes” on the clubs page.");
    await pressOn(opener(1));
    expect([section("What you wrote"), notes(1), await leave()]).toEqual([undefined, [expect.stringContaining("Plums.")], true]);
  });

  it("are named by their wine for a screen reader", async () => {
    const { eventId, pours: [first] } = await started();
    await write(bo, eventId, first, "Mine.");
    await open(eventId);
    for (const number of [1, 2]) await pressOn(opener(number));
    const named = ["Close the notes", "Change it", "Delete it", "Write a note"].flatMap((text) => [...document.querySelectorAll("button")].filter((one) => one.textContent === text).map((one) => one.getAttribute("aria-label")));
    expect(named).toEqual(["Close the notes about wine 1", "Close the notes about wine 2", "Change it: wine 1", "Delete it: wine 1", "Write a note: wine 2"]);
    await press("Change it");
    expect(document.querySelector("form")?.getAttribute("aria-label")).toBe("Change your note about wine 1");
  });

  it("say why one wasn't saved, and keep the words", async () => {
    const { clubId, eventId } = await started();
    await open(eventId);
    await pressOn(opener(1));
    await press("Write a note");
    await words("Plums");
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    await press("Save the note");
    expect([alertText() === null, typed()]).toEqual([false, "Plums"]);
    await here.put(clubId, bo);
    await press("Save the note");
    expect([alertText(), typed()]).toEqual(["This is for people who are coming to the tasting.", "Plums"]);
  });

  it("never let somebody write over a note of theirs that stands further down", async () => {
    const { clubId, eventId, pours: [first] } = await started({ seats: null });
    here.server.time.now -= 32 * HOUR;
    for (let n = 10; n < 60; n += 1) {
      const who = uuid(n);
      here.server.clubs.join({ accountId: who, memberId: member(who), handle: `guest_${n}`, displayName: `Guest ${n}` });
      await here.server.run(who, { kind: "join_club", clubId });
      await here.server.plan(who, { kind: "answer_event", eventId, coming: true });
    }
    here.server.time.now += 32 * HOUR;
    for (let n = 10; n < 60; n += 1) await write(uuid(n), eventId, first, `Note ${n}.`);
    here.server.time.now += 1000;
    await write(bo, eventId, first, "Mine.");
    await open(eventId);
    const answer = holdBack((url) => url.includes("view=notes") && url.includes("after="));
    await pressOn(opener(1));
    expect([notes(1).some((one) => one.includes("Mine.")), button("Write a note")]).toEqual([false, undefined]);
    await answer();
    expect([notes(1).at(-1)?.includes("Mine."), button("Write a note")]).toEqual([true, undefined]);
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
    await pressOn([...document.querySelectorAll("button")].findLast((one) => one.textContent === "Delete it"));
    expect([button("Delete it"), button("Write a note")]).toEqual([undefined, undefined]);
    await answer();
    expect(button("Write a note")).toBeDefined();
  });
});
