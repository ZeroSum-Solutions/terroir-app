import { act, useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { STORY_PAGE } from "@/domains/pilot/story/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import type { Held } from "../setup/held-screen";
import { useSheetsAside } from "../setup/use-sheets-aside";
import { ana, barolo, button, heldBack, openPanel as open, otherField, press, pretendStory, settle, watched, y2015, y2016 } from "./story.test-helper";
import { WinePanel } from "./wine-panel";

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

  it("stays when the browser goes back to another vintage behind it, and that vintage follows once it is closed", async () => {
    const server = pretendStory();
    const [older, other] = [server.review(), server.post()];
    server.statement("1998");
    closeAsABrowser();
    const { choose } = await open();
    await report(other);
    await choose(y2016);
    await settle();
    expect([note(), entries(), server.reads.length]).toEqual([NOTE, 3, 1]);
    // Back once more: the last one counts.
    await choose(y2015);
    await press("Not now");
    expect([note(), entries(), opener(older) !== null, document.activeElement]).toEqual([null, 1, true, document.querySelector("h2")]);
    expect(server.reads.map(({ editionId }) => editionId)).toEqual([undefined, y2015]);
  });

  it("is there still, and nothing is read again, when the browser comes back to its own vintage before it is closed", async () => {
    const server = pretendStory();
    const { id } = server.post();
    closeAsABrowser();
    const { choose } = await open();
    await report({ id });
    await choose(y2015);
    await choose(null);
    await press("Not now");
    expect([entries(), server.reads.length, document.activeElement]).toEqual([1, 1, opener({ id })]);
  });

  /** The panel on a page that can't find out who is here: it hides itself and puts the sheet aside until it knows. */
  async function openPage() {
    let change = (_next: { held?: Held | null; editionId?: string | null }) => {};
    function Page() {
      const [{ held, editionId }, set] = useState<{ held: Held | null; editionId: string | null }>({ held: null, editionId: null });
      useEffect(() => { change = (next) => set((before) => ({ ...before, ...next })); }, []);
      return <div ref={useSheetsAside(held)} tabIndex={-1}><div hidden={held !== null}><WinePanel wineId={barolo} editionId={editionId} accountId={ana} /></div></div>;
    }
    await mount(<Page />);
    await settle();
    return async (next: Parameters<typeof change>[0]) => { await act(async () => { change(next); }); await settle(); };
  }
  const STUCK = { message: "An invented failure." };

  it("comes back with the page that put it aside, whatever the browser chose or a new read took away meanwhile", async () => {
    const server = await watched((s) => s.post(), (s) => s.post());
    const [gone] = server.story.items;
    const change = await openPage();
    await report(gone);
    await change({ held: STUCK });
    expect(note()).toBe(null);
    gone.hidden = true;
    await act(async () => { requestPilotVisibilityCheck(); });
    await change({ editionId: y2015 });
    await change({ held: null });
    expect([note(), entries()]).toEqual([NOTE, 2]);
    await press("Not now");
    expect([note(), server.reads.at(-1)!.editionId]).toEqual([null, y2015]);
  });

  it("doesn't keep another vintage waiting when it went while it was put aside", async () => {
    const server = await watched((s) => s.post());
    const change = await openPage();
    await report(server.story.items[0]);
    await change({ editionId: y2015 });
    await change({ held: STUCK });
    expect(server.reads.at(-1)!.editionId).toBe(undefined);
    server.next = [Response.json({ code: "SETUP_AUTH_REQUIRED" }, { status: 401 })];
    await act(async () => { requestPilotVisibilityCheck(); });
    await change({ held: null });
    expect([note(), server.reads.at(-1)!.editionId]).toEqual([null, y2015]);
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
    expect([page.querySelector("h2")?.textContent, page.querySelector('[role="alert"]') !== null]).toEqual(["Story", true]);
  });
});
