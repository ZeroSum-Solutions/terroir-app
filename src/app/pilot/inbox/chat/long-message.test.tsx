import { beforeEach, describe, expect, it, vi } from "vitest";

import { isCut, LONG, pretendLines } from "@/components/terroir-ui/written-text.test-helper";
import { INBOX_PAGE } from "@/domains/pilot/inbox/port";

import { run } from "../inbox-test-helpers";
import { again, buttons, open, press, server, talk } from "./chat-test-helpers";

/** A message is as high as its words, and 50 px more where it has the button that opens it. The place to write is the last 100 px of the page. */
let lines: ReturnType<typeof pretendLines>, chatId = "", scrolled = 0;
const rows = () => [...document.querySelectorAll<HTMLElement>("[data-message]")];
const height = (row: Element) => lines.heightOf(row.querySelector("p[dir]")!) + (/Show (all|less)/.test(row.textContent ?? "") ? 50 : 0);
const sum = (some: Element[]) => some.reduce((all, one) => all + height(one), 0);
const say = (text: string) => run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text, wine: null, photos: [] });
/** Puts the lower end of the page at that of the screen. */
const goToEnd = () => { scrolled = Math.max(0, sum(rows()) + 100 - window.innerHeight); };
const topOf = (row: Element) => row.getBoundingClientRect().top;

beforeEach(async () => {
  lines = pretendLines();
  chatId = await talk();
  scrolled = 0;
  vi.stubGlobal("innerHeight", 800);
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) { if (this.matches("[class*=thread]")) goToEnd(); });
  vi.spyOn(window, "scrollBy").mockImplementation((how) => { scrolled += (how as unknown as ScrollToOptions).top ?? 0; });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const row = this.closest<HTMLElement>("[data-message]"), all = rows();
    if (row) return new DOMRect(0, sum(all.slice(0, all.indexOf(row))) - scrolled, 300, this === row ? height(row) : 44);
    if (this.matches('ol[aria-label="Messages"]')) return new DOMRect(0, -scrolled, 300, sum(all));
    return new DOMRect(0, sum(all) + (this.matches("[class*=end]") ? 100 : 0) - scrolled, 300, 0);
  });
});

describe("a long message", () => {
  it("stays where it is when a reader at the end opens it, and stays open when another one comes", async () => {
    await say(LONG);
    await open(`id=${chatId}`);
    const was = topOf(rows()[0]);
    await press("Show all");
    // The chat is taller now, and it goes along with its end only for a reader who is there.
    await lines.resize();
    expect(topOf(rows()[0])).toBe(was);
    await say("news");
    await again();
    expect([topOf(rows()[0]), isCut(document, LONG), buttons().includes("1 new message")]).toEqual([was, false, true]);
  });

  it("leaves a reader at the end who still sees it", async () => {
    lines.room = 2;
    const few = "one\ntwo\nthree\nfour";
    await say(few);
    await open(`id=${chatId}`);
    await press("Show all");
    await say("news");
    await again();
    expect([isCut(document, few), buttons().includes("1 new message")]).toEqual([false, false]);
  });

  it("moves no reader with the button that it gets, when earlier ones come in above", async () => {
    for (let index = 0; index < 3; index += 1) await say(`${LONG}${index}`);
    for (let index = 0; index < INBOX_PAGE; index += 1) await say(`Message ${index}`);
    await open(`id=${chatId}`);
    scrolled = 0;
    const first = rows()[0];
    await press("Show earlier messages");
    expect([rows().length, topOf(first), scrolled]).toEqual([INBOX_PAGE + 3, 0, 3 * (30 * 24 + 50)]);
  });
});
