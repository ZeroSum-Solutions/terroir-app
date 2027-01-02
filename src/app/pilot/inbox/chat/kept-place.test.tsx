import { readFileSync } from "node:fs";
import { join } from "node:path";

import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { INBOX_PAGE } from "@/domains/pilot/inbox/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { button, pretendInbox, run, settle, type PretendInbox } from "../inbox-test-helpers";
import { ChatScreen } from "./open-chat";

const route = vi.hoisted(() => ({ query: "", replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(route.query), useRouter: () => route }));

let server: PretendInbox;
let chatId = "";
/** What stands above the messages, and how far the page is scrolled. The screen is 500 high, and the place to write covers the last 60 of it in most tests. */
const HEAD = 200, FLOOR = 440;
let scrolled = 0, floor = 0;
let atEnd: (isIn: boolean) => void = () => undefined;

const rows = () => [...document.querySelectorAll<HTMLElement>("[data-message]")];
/** A removed one is lower than it was, and lower than what counts as a line. */
const height = (row: Element) => (row.textContent?.includes("was removed") ? 40 : photosOf(row) + wordsOf(row) + (row.querySelector("a") ? 50 : 0));
/** The photos stand above the words, and the wine below them. */
const photosOf = (row: Element) => (row.querySelector("[class*=photos]")?.children.length ?? 0) * (row.textContent?.includes("low photo") ? 100 : 900);
const wordsOf = (row: Element) => (row.textContent?.includes("tall") ? 1000 : row.querySelector("[class*=photos]") && !row.querySelector("p[dir]") ? 0 : 100);
const sum = (some: Element[]) => some.reduce((all, one) => all + height(one), 0);

/** Bo reads the chat with Ana. What Ana wrote goes when she withdraws her consent. */
beforeEach(async () => {
  server = await pretendInbox();
  chatId = await server.world.openChat(server.ana, server.bo);
  scrolled = 0;
  floor = FLOOR;
  vi.stubGlobal("innerHeight", 500);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private heard: (entries: { isIntersecting: boolean }[]) => void) {}
    observe(target: Element) { if (target.tagName === "DIV") atEnd = (isIntersecting) => this.heard([{ isIntersecting }]); }
    unobserve() {}
    disconnect() {}
  });
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => undefined);
  vi.spyOn(window, "scrollBy").mockImplementation((how) => { scrolled += (how as ScrollToOptions).top ?? 0; });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const all = rows(), at = all.indexOf(this as HTMLElement);
    if (at >= 0) return new DOMRect(0, HEAD + sum(all.slice(0, at)) - scrolled, 300, height(this));
    const its = this.matches("[data-message] :is(p[dir], [class*=photos])") ? this.closest("[data-message]")! : null;
    if (its && this.tagName === "DIV") return new DOMRect(0, its.getBoundingClientRect().top, 300, photosOf(its));
    if (its) return new DOMRect(0, its.getBoundingClientRect().top + photosOf(its), 300, wordsOf(its));
    const photos = this.parentElement?.matches("[data-message] [class*=photos]") ? this.parentElement : null;
    if (photos) return new DOMRect(0, photos.getBoundingClientRect().top + [...photos.children].indexOf(this) * 900, 300, 900);
    // What is open on a message is the last of it.
    const under = this.matches("[data-message] [class*=about]") ? this.closest("[data-message]")!.getBoundingClientRect() : null;
    if (under) return new DOMRect(0, under.bottom - 30, 300, 30);
    if (this.matches('ol[aria-label="Messages"]')) return new DOMRect(0, HEAD - scrolled, 300, sum(all));
    return this.matches("[class*=dock]") ? new DOMRect(0, floor, 300, 60) : new DOMRect();
  });
});
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const row = (words: string) => rows().find((one) => one.textContent?.includes(words))!;
/** So that the screen begins this far into the messages. */
const scrollInto = (way: number) => { scrolled = HEAD + way; };
/** Where a message is on the screen. */
const topOf = (words: string) => row(words).getBoundingClientRect().top;
/** An "a" in front is by Ana, anything else by Bo. */
const tell = (text: string) => run(server.world, text.startsWith("a") ? server.ana : server.bo, { kind: "send", to: { kind: "chat", chatId }, text, wine: null, photos: [] });
/** One by Ana with more in it than words. */
const add = (text: string | null, wine: { wineId: string; editionId: string | null } | null, ...photos: string[]) =>
  run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text, wine, photos: photos.map((mediaId) => ({ mediaId, description: null })) });
/** The page reads again, as it does by itself. */
const again = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
async function open(...texts: string[]) {
  for (const text of texts) await tell(text);
  route.query = `id=${chatId}`;
  await mount(<ChatScreen />);
  await settle();
  await act(async () => atEnd(false));
}
const consent = async (now: "withdrawn" | "given") => { await server.world.set(server.ana.accountId, { consent: now }); await again(); };
/** A finger, which the page may hold back. */
const tap = async (target: Element) => { await act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); }); await settle(); };

describe("the place of a reader in a chat", () => {
  const talk = ["a1", "a2", "b1", "a3", "b2", "b3", "b4"];

  it("stays when messages above it go, and when they come back", async () => {
    await open(...talk);
    scrollInto(350);
    const before = topOf("b2");
    await consent("withdrawn");
    expect([rows().length, topOf("b2")]).toEqual([4, before]);
    // Now b2 is the first that is all on the screen, and a3 comes back right above it.
    scrollInto(50);
    const first = topOf("b2");
    await consent("given");
    expect([rows().length, topOf("b2")]).toEqual([7, first]);
  });

  it("is that of the first message that begins on the screen, and not of one whose end shows", async () => {
    await open(...talk);
    // The last half of b1 shows, and a3, which goes, is between it and b2.
    scrollInto(250);
    const before = topOf("b2");
    await consent("withdrawn");
    expect(topOf("b2")).toBe(before);
  });

  it.each([["upper", 40, [-40, 60]], ["lower", 250, [250, 350]]] as const)("is that of a message at the %s edge when that is the only one left, if more than a line of it shows", async (_, way, after) => {
    await open("b1", "a1", "a2", "a3", "a4", "a5", "b2");
    scrollInto(way);
    await consent("withdrawn");
    expect([topOf("b1"), topOf("b2")]).toEqual(after);
  });

  it("is that of a message that fills half of the screen, also when it began before", async () => {
    await open("b0", "a1", "a2", "a3", "a4", "a5", "a6", "b tall", "a7", "a8", "b2");
    // The tall one ends at 300, and b2 begins behind the two that go.
    scrollInto(1400);
    await consent("withdrawn");
    expect(row("b tall").getBoundingClientRect().bottom).toBe(300);
    await consent("given");
    expect(row("b tall").getBoundingClientRect().bottom).toBe(300);
    // Once it fills less than that, the place is where b2 begins.
    scrollInto(1510);
    await consent("withdrawn");
    expect(topOf("b2")).toBe(390);
  });

  // The one before it, which the edge of the screen cuts, doesn't move either.
  it.each([["the reader", "b2"], ["somebody else", "a2"]])("is where a message begins that gets lower, when %s deletes it", async (_, words) => {
    await open("b1", words, "b3", "b4", "b5", "b6", "b7");
    scrollInto(50);
    // What was open on it goes with it.
    await click(row(words).querySelector("[aria-expanded]")!);
    await run(server.world, words === "b2" ? server.bo : server.ana, { kind: "delete", messageId: row(words).dataset.message! });
    await again();
    expect([topOf("b1"), topOf("was removed"), topOf("b3")]).toEqual([-50, 50, 90]);
  });

  it("is where a message begins when its wine goes, and when that comes back", async () => {
    const wine = await server.world.addWine();
    await open("b1", "b2");
    await add("Try it", wine);
    for (const text of ["b3", "b4", "b5", "b6"]) await tell(text);
    await again();
    scrollInto(150);
    for (const [hidden, high] of [[true, 100], [false, 150]] as const) {
      await server.world.hide(wine.wineId, hidden);
      await again();
      expect([topOf("b2"), topOf("Try it"), topOf("b3")]).toEqual([-50, 50, 50 + high]);
    }
  });

  it("is that of the words when somebody is in the middle of them, and a wine or a photo around them goes", async () => {
    const wine = await server.world.addWine(), mediaId = await server.world.addPhoto(server.ana.accountId);
    await open("b1", "b2");
    await add("a tall one", wine, mediaId);
    await tell("b3");
    await again();
    const words = () => row("a tall one").querySelector("p[dir]")!.getBoundingClientRect().top;
    scrollInto(200 + 900 + 400);
    expect([topOf("a tall one"), words()]).toEqual([-1300, -400]);
    for (const hidden of [true, false]) {
      await server.world.hide(wine.wineId, hidden);
      await again();
      expect([words(), topOf("b3")]).toEqual([-400, hidden ? 600 : 650]);
    }
    await server.world.removePhoto(mediaId);
    await again();
    expect([topOf("a tall one"), words()]).toEqual([-400, -400]);
  });

  it("is that of a photo when somebody looks at that, and the wine below goes and comes back", async () => {
    const wine = await server.world.addWine(), mediaId = await server.world.addPhoto(server.ana.accountId);
    await open("b1", "b2");
    await add("Look", wine, mediaId);
    await tell("b3");
    await again();
    scrollInto(200 + 300);
    for (const hidden of [true, false]) {
      await server.world.hide(wine.wineId, hidden);
      await again();
      expect([topOf("Look"), topOf("b3")]).toEqual([-300, hidden ? 700 : 750]);
    }
    // When the photo itself goes, the rest of the message comes to the top.
    await server.world.removePhoto(mediaId);
    await again();
    expect(topOf("Look")).toBe(0);
  });

  it.each([["of its words, when a line of them shows", 40, -40], ["of its end, when less of them shows", 60, -10]])("is that %s, in the last message when that begins above the screen", async (_, way, after) => {
    const wine = await server.world.addWine();
    await open("b1", "b2");
    await add("Try it", wine);
    await again();
    scrollInto(200 + way);
    await server.world.hide(wine.wineId, true);
    await again();
    expect(topOf("Try it")).toBe(after);
  });

  it.each(["the wine below it", "a message above it"])("is that of a photo without words when %s goes", async (what) => {
    const wine = await server.world.addWine();
    await open("b1", "b2");
    const { messageId } = await add(null, wine, await server.world.addPhoto(server.ana.accountId));
    await tell("b3");
    await again();
    const top = () => document.querySelector(`[data-message="${messageId}"]`)!.getBoundingClientRect().top;
    scrollInto(200 + 300);
    if (what === "the wine below it") await server.world.hide(wine.wineId, true);
    else await run(server.world, server.bo, { kind: "delete", messageId: row("b1").dataset.message! });
    await again();
    expect([top(), topOf("b3")]).toEqual([-300, what === "the wine below it" ? 600 : 650]);
  });

  it.each([["below", 2, 700], ["above", 0, 1600]])("is that of a photo when one %s it in the same message goes", async (_, gone, next) => {
    await open("b1", "b2");
    const photos = await Promise.all([0, 1, 2].map(() => server.world.addPhoto(server.ana.accountId)));
    await add("Look", null, ...photos);
    await tell("b3");
    await again();
    // The second one fills the screen.
    scrollInto(200 + 1200);
    const second = [...row("Look").querySelector("[class*=photos]")!.children][1];
    expect(second.getBoundingClientRect().top).toBe(-300);
    await server.world.removePhoto(photos[gone]);
    await again();
    expect([row("Look").contains(second), second.getBoundingClientRect().top, topOf("b3")]).toEqual([true, -300, next]);
  });

  it("is where a message begins on the screen when its photo goes, and not where its words do", async () => {
    const mediaId = await server.world.addPhoto(server.ana.accountId);
    await open("b1", "b2");
    await add("a low photo", null, mediaId);
    for (const text of ["b3", "b4", "b5", "b6"]) await tell(text);
    await again();
    scrollInto(150);
    await server.world.removePhoto(mediaId);
    await again();
    expect([topOf("a low photo"), topOf("b3")]).toEqual([50, 150]);
  });

  it("is where a message ends when something is open there and its wine goes", async () => {
    const wine = await server.world.addWine();
    await open("b1", "b2");
    await add("Try it", wine);
    for (const text of ["b3", "b4", "b5", "b6"]) await tell(text);
    await again();
    scrollInto(150);
    await click(row("Try it").querySelector("[aria-expanded]")!);
    await server.world.hide(wine.wineId, true);
    await again();
    expect([topOf("Try it"), topOf("b3")]).toEqual([100, 200]);
  });

  it.each([["below the screen", 400], ["behind the place to write", 585]])("is that of the words when what is open on the same message is %s", async (_, way) => {
    const wine = await server.world.addWine();
    await open("b1", "b2");
    await add("a tall one", wine);
    await tell("b3");
    await again();
    scrollInto(200 + way);
    await click(row("a tall one").querySelector("[aria-expanded]")!);
    await server.world.hide(wine.wineId, true);
    await again();
    expect(topOf("a tall one")).toBe(-way);
  });

  it.each([["the words when that lies behind", 120, -585], ["what is open when that is above", 0, -535]])("is that of %s the tabs, with the place to write below the screen", async (_, tabs, now) => {
    const wine = await server.world.addWine();
    await open("b1", "b2");
    await add("a tall one", wine);
    await tell("b3");
    await again();
    floor = 900;
    document.querySelector<HTMLElement>("[data-message]")!.parentElement!.style.scrollPaddingBottom = `${tabs}px`;
    scrollInto(200 + 585);
    await click(row("a tall one").querySelector("[aria-expanded]")!);
    await server.world.hide(wine.wineId, true);
    await again();
    expect(topOf("a tall one")).toBe(now);
  });

  it("knows from the list's own style how much lies under the tabs", () => {
    expect(readFileSync(join(__dirname, "chat.module.css"), "utf8")).toMatch(/\.messages \{[^}]*scroll-padding-bottom: var\(--under\);/);
  });

  it("is that of a removed message too, which is lower than a line", async () => {
    await open("b0", "a1", "a2", "a3", "b1", "a4", "a5", "a6", "a7", "b2");
    await run(server.world, server.bo, { kind: "delete", messageId: row("b1").dataset.message! });
    await again();
    scrollInto(300);
    const before = topOf("was removed");
    await consent("withdrawn");
    expect([before, topOf("was removed")]).toEqual([100, 100]);
  });

  it("is that of a message on which something is open", async () => {
    await open(...talk);
    scrollInto(200);
    await click(row("b2").querySelector("[aria-expanded]")!);
    const before = [topOf("b1"), topOf("b2")];
    await consent("withdrawn");
    expect(topOf("b2")).toBe(before[1]);
    expect(topOf("b1")).not.toBe(before[0]);
  });

  it("is that of one with something open also while what stands above the messages is on the screen", async () => {
    await open(...talk);
    await click(row("b1").querySelector("[aria-expanded]")!);
    scrollInto(-100);
    await consent("withdrawn");
    expect(topOf("b1")).toBe(300);
  });

  it("isn't that of one with something open above the screen", async () => {
    await open(...talk);
    await click(row("b1").querySelector("[aria-expanded]")!);
    scrollInto(350);
    const before = topOf("b2");
    await consent("withdrawn");
    expect(topOf("b2")).toBe(before);
  });

  it.each([["nothing else", 160, 6], ["a line of the last one before", 70, 5], ["a line of the next one", 200, 5], ["the next one behind the place to write", 150, 5]])("is where the messages went when all that can be read goes, with %s on the screen", async (_, way, many) => {
    await open("b1", ...Array.from({ length: many }, (_one, n) => `a${n}`), "b2");
    scrollInto(way);
    await consent("withdrawn");
    // b1 ends at the edge, and b2 follows.
    expect([topOf("b1"), topOf("b2")]).toEqual([-100, 0]);
  });

  it("is after a removed message too when all below that goes", async () => {
    await open("b0", "b1", "a1", "a2", "a3", "a4", "a5", "a6", "b2");
    await run(server.world, server.bo, { kind: "delete", messageId: row("b1").dataset.message! });
    await again();
    scrollInto(160);
    await consent("withdrawn");
    expect([topOf("was removed"), topOf("b2")]).toEqual([-40, 0]);
  });

  it("is after one that got lower above the screen when all below that goes", async () => {
    const wine = await server.world.addWine();
    await open("b0");
    await run(server.world, server.bo, { kind: "send", to: { kind: "chat", chatId }, text: "b1", wine, photos: [] });
    for (const text of ["a1", "a2", "a3", "a4", "a5", "a6", "b2"]) await tell(text);
    await again();
    scrollInto(260);
    await server.world.hide(wine.wineId, true);
    await consent("withdrawn");
    expect([topOf("b1"), topOf("b2")]).toEqual([-100, 0]);
  });

  it("is at the first one that is left when all above it and on the screen go", async () => {
    await open(...Array.from({ length: 9 }, (_, n) => `a${n}`), "b1", "b2");
    scrollInto(300);
    await consent("withdrawn");
    expect([topOf("b1"), topOf("b2")]).toEqual([0, 100]);
  });

  it("is at what is left of a message that filled the screen, when it is deleted", async () => {
    await open("b1", "b2");
    const { messageId } = await tell("a tall one");
    await tell("b3");
    await again();
    scrollInto(400);
    await run(server.world, server.ana, { kind: "delete", messageId });
    await again();
    expect([topOf("b2"), topOf("was removed"), topOf("b3")]).toEqual([-100, 0, 40]);
  });

  it.each(["Look", null])("is at the rest of a message too, when its photo goes that filled the screen (its words: %s)", async (words) => {
    await open("b1", "b2");
    const mediaId = await server.world.addPhoto(server.ana.accountId);
    await add(words, null, mediaId);
    await tell("b3");
    await again();
    scrollInto(400);
    await server.world.removePhoto(mediaId);
    await again();
    expect([topOf("b2"), topOf("b3")]).toEqual([-100, 100]);
  });

  it("doesn't leave what stands above the messages while that is on the screen", async () => {
    await open(...talk);
    for (const now of ["withdrawn", "given"] as const) {
      scrolled = HEAD - 100;
      await consent(now);
      expect([rows().length, scrolled]).toEqual([now === "given" ? 7 : 4, HEAD - 100]);
    }
    // Not for a message below the screen either, when none is on it.
    scrolled = -300;
    await consent("withdrawn");
    expect(scrolled).toBe(-300);
  });

  it("stays when earlier messages are shown", async () => {
    await open(...Array.from({ length: INBOX_PAGE + 3 }, (_, n) => `b${n}.`));
    scrolled = 30;
    const before = topOf("b4.");
    await click(button("Show earlier messages"));
    await settle();
    expect([rows().length, topOf("b4."), scrolled]).toEqual([INBOX_PAGE + 3, before, 330]);
    // That was for those alone. Later it goes by what is on the screen again.
    scrollInto(1000);
    const later = topOf("b12.");
    await run(server.world, server.bo, { kind: "delete", messageId: row("b2.").dataset.message! });
    await again();
    expect([rows()[2].textContent, topOf("b12.")]).toEqual([expect.stringContaining("was removed"), later]);
  });

  it("doesn't move for what comes below", async () => {
    await open(...talk);
    scrollInto(200);
    await tell("a4");
    await again();
    expect([rows().length, vi.mocked(window.scrollBy).mock.calls]).toEqual([8, []]);
  });

  it("stays below the messages when none of them was on the screen", async () => {
    await open(...talk);
    scrollInto(900);
    const before = topOf("b4");
    await consent("withdrawn");
    expect([rows().length, topOf("b4")]).toEqual([4, before]);
  });

  it("is where they were when all of them go", async () => {
    await open("a1", "a2");
    scrollInto(50);
    await consent("withdrawn");
    // The line that says so comes to the top.
    expect([rows().length, scrolled]).toEqual([0, HEAD]);
    scrollInto(50);
    await consent("given");
    expect([rows().length, scrolled]).toEqual([2, HEAD + 50]);
  });

  it("is that of the messages when only a line of what stands above them shows", async () => {
    await open(...talk);
    scrollInto(-30);
    const before = topOf("b1");
    await consent("withdrawn");
    expect(topOf("b1")).toBe(before);
  });

  it("is kept for the keyboard too: it goes on at the next message, or at the last one before", async () => {
    await open("b1", "a1", "b2", "b3", "a2");
    row("a1").querySelector<HTMLElement>("[aria-expanded]")!.focus();
    await consent("withdrawn");
    expect(document.activeElement).toBe(row("b2"));
    await consent("given");
    expect(document.activeElement).toBe(row("b2"));
    row("a2").focus();
    await consent("withdrawn");
    expect(document.activeElement).toBe(row("b3"));
  });

  it("leaves the keyboard where it is when its own message stays", async () => {
    await open("a1", "b1", "a2");
    const more = row("b1").querySelector<HTMLElement>("[aria-expanded]")!;
    more.focus();
    await consent("withdrawn");
    expect([rows().length, document.activeElement]).toEqual([1, more]);
  });

  it("holds a tap back right after something above it went, because what is under the finger may have moved", async () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
    await open("b1", "a1", "b2");
    await click(row("b2").querySelector("[aria-expanded]")!);
    now.mockReturnValue(20_000);
    await consent("withdrawn");
    await tap(button("Delete"));
    expect(server.sent.filter(({ command }) => command.kind === "delete")).toEqual([]);
    now.mockReturnValue(21_000);
    await tap(button("Delete"));
    expect(server.sent.filter(({ command }) => command.kind === "delete")).toHaveLength(1);
  });
});

it("tells the reader of no new message that has gone again, also when the next one comes", async () => {
  const news = () => [...document.querySelectorAll("button")].map(({ textContent }) => textContent).filter((words) => words?.includes("new message"));
  await open("b1");
  const { messageId } = await tell("a1");
  await again();
  expect(news()).toEqual(["1 new message"]);
  await run(server.world, server.ana, { kind: "delete", messageId });
  await again();
  expect(news()).toEqual([]);
  const next = await tell("a2");
  await again();
  expect(news()).toEqual(["1 new message"]);
  await click(button("1 new message"));
  expect(document.activeElement?.getAttribute("data-message")).toBe(next.messageId);
  expect(news()).toEqual([]);
});
