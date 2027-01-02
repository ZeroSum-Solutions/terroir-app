import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NEW_COUNT_MAX, STORY_PAGE } from "@/domains/pilot/story/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup } from "@/test/render";

import { ana, barolo, bo, button, focusAround, heldBack, loseFocus, marks, openPanel as open, otherField, press, pretendStory, said, settle, uuid, watched, y2015, y2016 } from "./story.test-helper";
import { newWords } from "./watch-bar";

afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); otherField().remove(); });

const alert = () => document.querySelector('[role="alert"]')?.textContent;
const count = () => document.querySelectorAll("li").length;

describe("watching a wine", () => {
  it("starts and stops with one button that keeps the focus", async () => {
    const server = pretendStory();
    server.post();
    await open();
    const late = heldBack();
    server.nextSent = [late.held];
    button("Watch this wine")!.focus();
    await press("Watch this wine");
    loseFocus();
    await late.go();
    expect(said()).toContain("You’re watching this wine.");
    expect(document.activeElement).toBe(button("Stop watching"));
    await press("Stop watching");
    expect(button("Watch this wine")).toBeDefined();
    expect(server.sent.map((command) => command.kind)).toEqual(["watch", "unwatch"]);
  });

  it("leaves the focus where the reader has gone meanwhile", async () => {
    const server = await watched((s) => { for (let n = 0; n <= STORY_PAGE; n += 1) s.post(); });
    await open();
    for (const words of ["Show older entries", "Mark all as read", "Stop watching"]) {
      const late = heldBack();
      server.next = [late.held];
      await press(words);
      otherField().focus();
      await late.go();
      expect([words, button(words), document.activeElement]).toEqual([words, undefined, otherField()]);
    }
  });

  it("offers a visitor nothing to watch", async () => {
    pretendStory(null).post();
    await open(null);
    expect(document.querySelectorAll("li")).toHaveLength(1);
    expect(button("Watch this wine")).toBeUndefined();
  });

  it("doesn't take the watch back with the second half of a double tap", async () => {
    const server = pretendStory();
    await open();
    const tap = (words: string) => act(async () => { button(words)!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })); });
    vi.spyOn(performance, "now").mockReturnValue(10_000);
    await press("Watch this wine");
    await tap("Stop watching");
    await settle();
    expect(server.sent.map((command) => command.kind)).toEqual(["watch"]);
    vi.spyOn(performance, "now").mockReturnValue(11_000);
    await tap("Stop watching");
    expect(server.sent.map((command) => command.kind)).toEqual(["watch", "unwatch"]);
  });

  it("says why it was refused, with the way on", async () => {
    const server = pretendStory();
    await open();
    server.nextSent = [Response.json({ code: "PEOPLE_NOT_JOINED" }, { status: 409 }), Response.json({ code: "STORY_WATCHES_FULL" }, { status: 409 })];
    await press("Watch this wine");
    expect(document.querySelector('[role="alert"] a')!.getAttribute("href")).toBe("/pilot/people/join");
    await press("Watch this wine");
    expect(document.querySelector('[role="alert"]')!.textContent).toContain("You can watch up to 200 wines.");
    expect(button("Watch this wine")).toBeDefined();
  });

  it("keeps the focus in the story when the button it was on goes with the wine", async () => {
    const server = pretendStory();
    await open();
    server.next = [Response.json({ code: "STORY_NOT_FOUND" }, { status: 404 })];
    button("Watch this wine")!.focus();
    await press("Watch this wine");
    expect([button("Watch this wine"), button("Stop watching"), document.activeElement]).toEqual([undefined, undefined, document.querySelector("h2")]);
  });

  it.each([["Try again", () => press("Try again")], ["a return to the tab", async () => { await act(async () => { requestPilotVisibilityCheck(); }); await settle(); }]])("says only once that the wine is gone when a press and the older entries were both refused, and not again after %s", async (_, readAgain) => {
    const server = pretendStory();
    for (let n = 0; n <= STORY_PAGE; n += 1) server.post();
    await open();
    const gone = () => Response.json({ code: "STORY_NOT_FOUND" }, { status: 404 });
    server.nextSent = [gone()];
    await press("Watch this wine");
    expect(alert()).toContain("We can't find that wine.");
    server.next = [gone()];
    await press("Show older entries");
    expect([document.querySelectorAll('[role="alert"]').length, alert()]).toEqual([1, expect.stringContaining("We can't find that wine.")]);
    await readAgain();
    expect([alert(), button("Watch this wine")]).toEqual([undefined, expect.anything()]);
  });

  it("asks who is signed in when it was refused for somebody else", async () => {
    const server = pretendStory();
    const rechecks = vi.fn();
    window.addEventListener("terroir:session-changed", rechecks);
    await open();
    server.nextSent = [Response.json({ code: "ACCOUNT_CHANGED" }, { status: 409 })];
    await press("Watch this wine");
    expect([alert(), rechecks.mock.calls.length]).toEqual([expect.stringContaining("Someone else is signed in"), 1]);
    window.removeEventListener("terroir:session-changed", rechecks);
  });

  it("reads how things are after an answer that never came, and only then says it doesn't know", async () => {
    const server = pretendStory();
    await open();
    const aboutAnother = Response.json({ version: 1, operationKey: uuid(1), replayed: false, kind: "unwatch", wineId: barolo, outcome: "done" });
    server.nextSent = ["lost", new Response("<html>", { status: 502 }), aboutAnother, "saved but lost"];
    for (let n = 0; n < 3; n += 1) {
      const late = heldBack();
      server.next = [late.held];
      await press("Watch this wine");
      expect(alert()).toBeUndefined();
      await late.go();
      expect(alert()).toContain("didn’t get a clear answer");
    }
    await press("Watch this wine");
    expect([alert(), button("Stop watching")]).toEqual([undefined, expect.anything()]);
  });

  it("keeps the button busy until it has its new words", async () => {
    const server = pretendStory();
    await open();
    const late = heldBack();
    server.next = [late.held];
    await press("Watch this wine");
    expect(button("Watch this wine")!.disabled).toBe(true);
    await late.go();
    expect(button("Stop watching")!.disabled).toBe(false);
  });

  it("says that it was saved when only the story didn't come back", async () => {
    const server = pretendStory();
    await open();
    server.next = ["lost", "lost"];
    server.nextSent = ["lost"];
    await press("Watch this wine");
    expect(document.body.textContent).not.toContain("That was saved");
    expect(button("Watch this wine")!.disabled).toBe(false);
    await press("Watch this wine");
    expect(alert()).toContain("That was saved, but we couldn’t load the story again.");
    await press("Try again");
    expect([alert(), button("Stop watching")]).toEqual([undefined, expect.anything()]);
  });

  it("speaks of saving only until the story shows what was saved", async () => {
    const server = pretendStory();
    server.post();
    const { choose } = await open();
    await press("Watch this wine");
    server.next = ["lost", "lost"];
    await choose(y2016);
    await settle();
    await choose(null);
    await settle();
    expect(alert()).toContain("We couldn’t load this.");
    server.next = [Response.json({ code: "SETUP_ACTOR_DISABLED" }, { status: 403 }), "lost"];
    await press("Try again");
    expect(alert()).toBe("This account is turned off.");
    await press("Try again");
    expect(alert()).toContain("We couldn’t load this.");
  });

  it("says it beside the button, also for what is chosen next, and never in place of a refusal", async () => {
    const server = await watched((s) => { for (let n = 0; n < STORY_PAGE + 3; n += 1) s.post(); });
    const { choose } = await open();
    const saved = "That was saved, but we couldn’t load the story again.";
    server.next = ["lost", "lost"];
    await press("Mark all as read");
    expect(document.body.textContent!.indexOf(saved)).toBeLessThan(document.body.textContent!.indexOf("Opened it tonight."));
    await choose(y2015);
    await settle();
    expect(alert()).toContain(saved);
    await choose(null);
    await settle();
    expect([alert(), marks().length]).toEqual([undefined, 0]);
    // The recheck reads the story again, and the server names the same person.
    const forBo = () => Response.json({ version: 1, accountId: bo, view: "story", body: {} });
    server.next = [forBo(), forBo()];
    await press("Stop watching");
    expect(alert()).toBe("Someone else is signed in on this device now.");
  });

  it("brings the watch along with older entries, and the older entries along with the watch", async () => {
    const server = pretendStory();
    for (let n = 0; n < 2 * STORY_PAGE + 1; n += 1) server.post();
    await open();
    server.next = ["lost"];
    await press("Watch this wine");
    button("Show older entries")!.focus();
    await press("Show older entries");
    expect([count(), alert(), button("Stop watching")]).toEqual([2 * STORY_PAGE, undefined, expect.anything()]);
    expect(document.activeElement).toBe(document.querySelectorAll("li")[STORY_PAGE]);
    const late = heldBack();
    server.next = [late.held];
    await press("Show older entries");
    await press("Stop watching");
    await late.go();
    expect([count(), button("Watch this wine")]).toEqual([2 * STORY_PAGE + 1, expect.anything()]);
  });

  it("lets the next page wait for a command that is on its way, but not for long", async () => {
    const server = pretendStory();
    await open();
    for (const [words, isWaiting] of [["Watch this wine", true], ["Stop watching", false]] as const) {
      const late = heldBack();
      server.nextSent = [late.held];
      await press(words);
      const before = server.reads.length;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await cleanup();
      vi.advanceTimersByTime(isWaiting ? 1_999 : 2_000);
      vi.useRealTimers();
      await open();
      expect(server.reads.length - before).toBe(isWaiting ? 0 : 1);
      await late.go();
      expect(button("Stop watching")).toBeDefined();
    }
  });

  it("goes on with the vintage that was chosen meanwhile", async () => {
    const server = pretendStory();
    server.review();
    const { choose } = await open();
    const late = heldBack();
    server.nextSent = [late.held];
    await press("Watch this wine");
    await choose(y2015);
    await settle();
    await late.go();
    expect([count(), button("Stop watching")]).toEqual([1, expect.anything()]);
    expect(server.reads.at(-1)!.editionId).toBe(y2015);
  });
});

describe("what is new", () => {
  it("counts as far as the port does", () => {
    expect([newWords(1), newWords(NEW_COUNT_MAX)]).toEqual(["1 new", "99+ new"]);
  });

  it("marks it, counts it, and clears it for good on a press", async () => {
    const server = await watched((s) => { s.statement("1955"); s.post(); s.post(ana); });
    await open();
    expect([marks().length, said()]).toEqual([2, expect.stringContaining("2 new since you last read its story")]);
    expect(marks().every((line) => line.textContent!.startsWith("New"))).toBe(true);
    // Opening the page takes nobody's focus.
    expect(document.activeElement).toBe(document.body);
    await press("Mark all as read");
    expect([marks().length, button("Mark all as read")]).toEqual([0, undefined]);
    expect(document.activeElement).toBe(document.querySelector("h2"));
    expect(server.sent.map((command) => command.kind)).toEqual(["mark_read"]);
  });

  it("keeps new what came after the story was read", async () => {
    const server = await watched((s) => { s.post(); });
    await open();
    server.lesson();
    await press("Mark all as read");
    expect([marks().length, said()]).toEqual([1, expect.stringContaining("1 new")]);
  });

  it("keeps new what came to the top while older entries were read", async () => {
    const server = await watched((s) => { for (let n = 0; n < STORY_PAGE + 3; n += 1) s.post(); });
    await open();
    server.lesson();
    await press("Show older entries");
    await press("Mark all as read");
    expect([server.sent.length, marks().length, said()]).toEqual([1, 1, expect.stringContaining("1 new")]);
  });

  it("tells a mark that got lost from one whose answer did, or that was saved without the story", async () => {
    const server = await watched((s) => { s.post(); s.post(ana); });
    await open();
    server.nextSent = ["lost", "saved but lost"];
    const late = heldBack();
    server.next = [late.held];
    button("Mark all as read")!.focus();
    await press("Mark all as read");
    loseFocus();
    await late.go();
    expect([marks().length, alert(), document.activeElement]).toEqual([1, expect.stringContaining("didn’t get a clear answer"), document.querySelector("h2")]);
    focusAround();
    await press("Mark all as read");
    expect([marks().length, alert(), document.activeElement]).toEqual([0, undefined, document.querySelector("h2")]);
    server.post();
    await cleanup();
    await open();
    await press("Only new");
    server.next = ["lost"];
    await press("Mark all as read");
    expect(alert()).toContain("That was saved, but we couldn’t load the story again.");
  });

  it("shows everything again once the watch ends", async () => {
    await watched((s) => { s.post(); s.post(ana); });
    await open();
    await press("Only new");
    await press("Stop watching");
    expect([count(), button("Only new")]).toEqual([2, undefined]);
  });

  it("shows only what is new on request, and everything again once that is read", async () => {
    await watched((s) => { s.statement("1955"); s.post(ana); });
    await open();
    expect(document.querySelectorAll("li")).toHaveLength(2);
    button("Only new")!.focus();
    await press("Only new");
    expect([document.querySelectorAll("li").length, button("Only new")!.getAttribute("aria-pressed")]).toEqual([1, "true"]);
    expect(document.activeElement).toBe(button("Only new"));
    await press("Mark all as read");
    expect([document.querySelectorAll("li").length, button("Only new")]).toEqual([2, undefined]);
  });

  it("shows everything as read when the choice changed while it was being marked", async () => {
    const server = await watched((s) => { s.statement("1955"); s.post(ana); });
    await open();
    await press("Only new");
    const late = heldBack();
    server.nextSent = [late.held];
    await press("Mark all as read");
    await press("Only new");
    await late.go();
    expect([count(), marks().length, said()]).toEqual([2, 0, expect.stringContaining("Nothing is new")]);
  });

  it("keeps a way back to the whole story when the watch went meanwhile", async () => {
    const server = await watched((s) => { s.post(ana); s.post(); });
    await open();
    const late = heldBack();
    server.next = [late.held];
    await press("Stop watching");
    await press("Only new");
    await late.go();
    expect([count(), button("Watch this wine")]).toEqual([0, expect.anything()]);
    await press("Only new");
    expect([count(), button("Only new")]).toEqual([2, undefined]);
  });

  it("gives the focus to the title when the button that was pressed goes", async () => {
    const server = await watched((s) => { s.post(); });
    await open();
    await server.story.as(ana).run({ version: 1, accountId: ana, operationKey: uuid(2), command: { kind: "mark_read", wineId: barolo, readTo: server.story.stamp() } });
    await press("Only new");
    button("Only new")!.focus();
    await press("Only new");
    expect([button("Only new"), document.activeElement]).toEqual([undefined, document.querySelector("h2")]);
  });

  it("keeps the older pages open when it is marked as read", async () => {
    await watched((s) => { for (let n = 0; n < STORY_PAGE + 3; n += 1) s.post(); });
    await open();
    await press("Show older entries");
    await press("Mark all as read");
    expect([document.querySelectorAll("li").length, marks().length]).toEqual([STORY_PAGE + 3, 0]);
  });
});
