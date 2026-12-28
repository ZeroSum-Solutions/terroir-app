import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { STORY_PAGE } from "@/domains/pilot/story/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click } from "@/test/render";

import { button, heldBack, openPanel as open, otherField, press, pretendStory, settle, watched } from "./story.test-helper";

afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); otherField().remove(); });

const NOTE = "An invented note";
const entries = () => document.querySelectorAll("li[data-entry]").length;
/** What is typed in the open sheet, or null when none is open. */
const note = () => document.querySelector<HTMLTextAreaElement>("dialog[open] textarea")?.value ?? null;

const opener = ({ id }: { id: string }) => document.querySelector<HTMLElement>(`[data-entry$="${id}"] button[aria-label^="Report"]`)!;

/** A browser gives the focus back to what had it before the sheet. This DOM doesn't. */
function closeAsABrowser() {
  const { showModal, close } = HTMLDialogElement.prototype;
  let before: Element | null = null;
  vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) { before = document.activeElement; showModal.call(this); });
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) { (before as HTMLElement | null)?.focus(); close.call(this); });
}

/** Opens the report about one entry and types a note. */
async function report(item: { id: string }) {
  opener(item).focus();
  await click(opener(item));
  const field = document.querySelector<HTMLTextAreaElement>("dialog textarea")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, NOTE);
  await act(async () => { field.dispatchEvent(new Event("input", { bubbles: true })); });
}

describe("an open report", () => {
  it("keeps its entry when a new read no longer has it, until the sheet is closed", async () => {
    const server = await watched((s) => s.post(), (s) => s.post());
    const [gone] = server.story.items;
    closeAsABrowser();
    await open();
    const late = heldBack();
    server.next = [late.held];
    await press("Stop watching");
    await report(gone);
    gone.hidden = true;
    await late.go();
    expect([note(), entries()]).toEqual([NOTE, 2]);
    await press("Not now");
    expect([entries(), button("Watch this wine")?.disabled, document.activeElement]).toEqual([1, false, document.querySelector("h2")]);
  });

  it("doesn't hold the new story back when that still has its entry", async () => {
    const server = await watched((s) => s.post(), (s) => s.post());
    const [kept, gone] = server.story.items;
    await open();
    const late = heldBack();
    server.next = [late.held];
    await press("Stop watching");
    await report(kept);
    gone.hidden = true;
    await late.go();
    expect([note(), entries(), button("Watch this wine") !== undefined]).toEqual([NOTE, 1, true]);
  });

  it.each(["Stop watching", "Mark all as read"])("gives the focus back to its entry when that stays, whenever the answer comes: %s", async (words) => {
    const server = await watched((s) => s.post(), (s) => s.post());
    const [kept] = server.story.items;
    closeAsABrowser();
    await open();
    const late = heldBack();
    server.nextSent = [late.held];
    await press(words);
    await report(kept);
    await late.go();
    await press("Not now");
    expect([entries(), button(words), document.activeElement]).toEqual([2, undefined, opener(kept)]);
  });

  it("doesn't hold back that the story couldn't be read, which takes nothing away", async () => {
    const server = await watched((s) => s.post());
    await open();
    const late = heldBack();
    server.next = [late.held.then(() => "lost")];
    await press("Stop watching");
    await report(server.story.items[0]);
    await late.go();
    expect([note(), button("Try again") !== undefined]).toEqual([NOTE, true]);
  });

  it.each([["Only new", "Mark all as read"], ["Only new", "Stop watching"], ["Mark all as read", "Only new"]])("is still there when Only new ends behind it: %s, then %s", async (...presses) => {
    const server = await watched((s) => s.post(), (s) => s.post());
    await open();
    const late = heldBack();
    server.nextSent = [late.held];
    for (const words of presses) await press(words);
    await report(server.story.items[0]);
    await late.go();
    expect(note()).toBe(NOTE);
    await press("Not now");
    expect([entries(), button("Only new"), document.activeElement]).toEqual([2, undefined, document.querySelector("h2")]);
  });

  it("keeps its entry also when the browser closes the sheet while it is sending", async () => {
    const server = await watched((s) => s.post());
    const [gone] = server.story.items;
    await open();
    const [read, sent] = [heldBack(), heldBack()];
    server.next = [read.held];
    await press("Stop watching");
    await report(gone);
    await click(document.querySelector("dialog input[type=radio]")!);
    server.nextSent = [sent.held];
    await press("Send report");
    gone.hidden = true;
    await read.go();
    await act(async () => { document.querySelector("dialog")!.close(); });
    await settle();
    expect(note()).toBe(NOTE);
    await sent.go();
    expect(note()).toBe(NOTE);
    await press("Not now");
    expect(entries()).toBe(0);
  });

  it("stays when the reader comes back to the tab, though its entry is gone by then", async () => {
    const server = await watched((s) => s.post(), (s) => s.post());
    const [gone] = server.story.items;
    await open();
    await report(gone);
    gone.hidden = true;
    server.post();
    await act(async () => { requestPilotVisibilityCheck(); });
    await settle();
    expect([server.reads.length, note(), entries()]).toEqual([2, NOTE, 2]);
    await press("Not now");
    expect([note(), entries(), document.querySelector(`[data-entry$="${gone.id}"]`)]).toEqual([null, 2, null]);
  });

  it.each([["STORY_NOT_FOUND", 404, true], ["SETUP_ACTOR_DISABLED", 403, true], ["SETUP_AUTH_REQUIRED", 401, false], ["age_needed", 403, false]])("when the older entries are refused with %s", async (code, status, stays) => {
    const server = pretendStory();
    for (let n = 0; n <= STORY_PAGE; n += 1) server.post();
    const { page } = await open();
    const late = heldBack();
    const refusal = () => Response.json({ code }, { status });
    // The second is for the recheck, which reads the story again.
    server.next = [late.held.then(refusal), refusal()];
    await press("Show older entries");
    await report(server.story.items.at(-1)!);
    await late.go();
    // What was typed is private to who was signed in then.
    expect([note(), entries()]).toEqual(stays ? [NOTE, STORY_PAGE] : [null, 0]);
    if (stays) await press("Not now");
    await settle();
    expect(entries()).toBe(0);
    expect(page.innerHTML === "").toBe(code === "STORY_NOT_FOUND" || code === "age_needed");
  });
});
