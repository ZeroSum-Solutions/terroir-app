import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { STORY_PAGE } from "@/domains/pilot/story/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup } from "@/test/render";

import { openPages } from "./open-pages";
import { button, drawPanel, follow, heldBack, openPanel as open, press, pretendStory, settle, watched, y2015 } from "./story.test-helper";

afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); });

const entries = () => document.querySelectorAll("li[data-entry]").length;
const alert = () => document.querySelector('[role="alert"]')?.textContent;
const come = () => Promise.resolve();
/** The reader comes back with the browser's Back or a reload: the page is made anew, its place in the history is the same. */
async function comeBack() { await cleanup(); return drawPanel(); }
const returnToTab = async () => { await act(async () => { requestPilotVisibilityCheck(); }); await settle(); };
/** Where the browser is. `goTo` leads there as Back does: at once, before the page is drawn. */
const place = () => ({ state: window.history.state, address: window.location.href });
const goTo = ({ state, address }: ReturnType<typeof place>) => window.history.replaceState(state, "", address);
/** A story of three pages and one entry more, of which three pages are open. */
async function threeOpen() {
  const server = pretendStory();
  for (let n = 0; n < 3 * STORY_PAGE + 1; n += 1) server.post();
  const { choose } = await open();
  await press("Show older entries");
  await press("Show older entries");
  return { server, choose };
}

describe("the older entries of a story after the browser's Back", () => {
  it("are there again, and the first ones don't wait for them", async () => {
    const { server } = await threeOpen();
    const late = heldBack();
    server.next = [come(), late.held];
    await comeBack();
    expect([entries(), button("Show older entries")!.disabled]).toEqual([STORY_PAGE, true]);
    await late.go();
    expect([entries(), button("Show older entries")!.disabled]).toEqual([3 * STORY_PAGE, false]);
    await press("Show older entries");
    expect([entries(), button("Show older entries")]).toEqual([3 * STORY_PAGE + 1, undefined]);
    await comeBack();
    expect(entries()).toBe(3 * STORY_PAGE + 1);
  });

  it("keep only their number with the page, beside what the router has there", async () => {
    pretendStory();
    await open();
    expect(window.history.state).toBeNull();
    await cleanup();
    await threeOpen();
    expect(window.history.state).toEqual({ storyPages: 3 });
    window.history.replaceState({ ...window.history.state, router: "its own" }, "");
    await press("Show older entries");
    expect(window.history.state).toEqual({ storyPages: 4, router: "its own" });
  });

  it("are closed for who opens the wine anew", async () => {
    const { server } = await threeOpen();
    await cleanup();
    const before = server.reads.length;
    await open();
    expect([entries(), server.reads.length - before]).toEqual([STORY_PAGE, 1]);
  });

  it("are there again when Back leads from one vintage to the whole wine", async () => {
    const { server, choose } = await threeOpen();
    server.review();
    const whole = place();
    follow(y2015);
    await choose(y2015);
    await settle();
    expect(entries()).toBe(1);
    goTo(whole);
    await choose(null);
    await settle();
    expect(entries()).toBe(3 * STORY_PAGE);
  });

  it.each(["before it", "after it"])("aren't lost to a vintage that is still on the page, when that began to read %s", async (began) => {
    const { server, choose } = await threeOpen();
    for (let n = 0; n <= STORY_PAGE; n += 1) server.post(undefined, undefined, y2015);
    const whole = place();
    follow(y2015);
    await choose(y2015);
    await settle();
    const late = heldBack();
    server.next = [late.held];
    if (began === "after it") goTo(whole);
    await press("Show older entries");
    goTo(whole);
    await late.go();
    expect([entries(), window.history.state]).toEqual([STORY_PAGE + 1, { storyPages: 3 }]);
    await choose(null);
    await settle();
    expect(entries()).toBe(3 * STORY_PAGE);
  });

  it("are as they were after Only new, which starts from the top and is not kept", async () => {
    const server = await watched((s) => { for (let n = 0; n < 2 * STORY_PAGE + 1; n += 1) s.post(); });
    await open();
    await press("Show older entries");
    const before = server.reads.length;
    await press("Only new");
    expect([entries(), server.reads.length - before, window.history.state]).toEqual([STORY_PAGE, 1, { storyPages: 2 }]);
    await press("Only new");
    expect(entries()).toBe(2 * STORY_PAGE);
  });

  it("can be asked for once more when the connection fails on the way", async () => {
    const { server } = await threeOpen();
    server.next = [come(), "lost"];
    await comeBack();
    expect([entries(), alert()]).toEqual([STORY_PAGE, expect.stringContaining("couldn’t load")]);
    await press("Try again");
    expect([entries(), alert()]).toEqual([3 * STORY_PAGE, undefined]);
  });

  it("stay on the page while the story is read again, also when they weren't all there yet", async () => {
    const { server } = await threeOpen();
    const [first, second, third] = [heldBack(), heldBack(), heldBack()];
    server.next = [come(), first.held];
    await returnToTab();
    expect(entries()).toBe(3 * STORY_PAGE);
    server.next = [come(), come(), second.held];
    await comeBack();
    expect(entries()).toBe(2 * STORY_PAGE);
    server.next = [come(), third.held];
    await returnToTab();
    expect(entries()).toBe(2 * STORY_PAGE);
    await third.go();
    expect(entries()).toBe(3 * STORY_PAGE);
  });

  it("are as many as there still are", async () => {
    const { server } = await threeOpen();
    for (const item of server.story.items.slice(STORY_PAGE)) item.deleted = true;
    await comeBack();
    expect([entries(), window.history.state]).toEqual([STORY_PAGE, { storyPages: 1 }]);
  });
});

describe("the open pages of a list", () => {
  it.each([[3, 3], ["3", 1], [2.5, 1], [-4, 1], [1e9, 50], [[3], 1], [undefined, 1]])("takes nothing odd from the history: %j", (kept, pages) => {
    window.history.replaceState({ rowsPages: kept }, "", "/pilot/rows");
    expect(openPages("rows", "/pilot/rows").before()).toBe(pages);
  });

  it("knows its page by the address, however that is spelled, and each list by its name", () => {
    window.history.replaceState(null, "", "/pilot/rows?text=old%20vines#here");
    const places = window.history.length;
    openPages("rows", "/pilot/rows?text=old+vines").keep(2);
    openPages("rows", "/pilot/rows?text=old").keep(4);
    openPages("rows", "/pilot/other?text=old+vines").keep(3);
    openPages("others", "/pilot/rows?text=old+vines").keep(5);
    expect([window.history.state, window.location.hash, window.history.length]).toEqual([{ rowsPages: 2, othersPages: 5 }, "#here", places]);
    expect(openPages("rows", "/pilot/rows?text=old").before()).toBe(1);
  });
});
