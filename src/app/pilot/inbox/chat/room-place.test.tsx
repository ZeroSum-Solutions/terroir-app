import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { INBOX_PAGE } from "@/domains/pilot/inbox/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { button, pretendInbox, pressInSheet, run, settle, type PretendInbox } from "../inbox-test-helpers";
import { ChatScreen } from "./open-chat";

const route = vi.hoisted(() => ({ query: "", replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(route.query), useRouter: () => route }));

type Person = PretendInbox["ana"];
let server: PretendInbox;
let cy: Person;
let chatId = "";
/** How far the page is scrolled past what stands above the messages. Each message is 100 high, and 40 more with a name above it. The screen is 500 high. */
let scrolled = 0;
let atEnd: (isIn: boolean) => void = () => undefined;

const rows = () => [...document.querySelectorAll<HTMLElement>("[data-message]")];
const height = (row: Element) => (row.querySelector("[class*=writer]") ? 140 : 100);
const sum = (some: Element[]) => some.reduce((all, one) => all + height(one), 0);

/** Bo reads the room of a club, in which Ana and Cy write. */
beforeEach(async () => {
  server = await pretendInbox();
  const { world, ana, bo } = server;
  cy = await world.join({ handle: "cy_test", displayName: "Cy" });
  const clubId = await world.startClub(ana, "Tuesday Tasters");
  for (const person of [bo, cy]) await world.enterClub(clubId, person);
  const answer = await world.reader(bo.accountId).read({ view: "room", clubId });
  if (!answer.ok) throw new Error(answer.refusal);
  chatId = answer.value.room.chatId;
  scrolled = 0;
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
    if (at >= 0) return new DOMRect(0, sum(all.slice(0, at)) - scrolled, 300, height(this));
    if (this.matches('ol[aria-label="Messages"]')) return new DOMRect(0, -scrolled, 300, sum(all));
    return this.matches("[class*=dock]") ? new DOMRect(0, 440, 300, 60) : new DOMRect();
  });
});
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const row = (words: string) => rows().find((one) => one.textContent?.includes(words))!;
/** Where a message ends on the screen. */
const endOf = (words: string) => row(words).getBoundingClientRect().bottom;
const tell = (by: Person, text: string) => run(server.world, by, { kind: "send", to: { kind: "room", chatId, from: by.memberId }, text, wine: null, photos: [] });
/** The page reads again, as it does by itself. */
const again = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
async function open(...told: [Person, string][]) {
  for (const [by, text] of told) await tell(by, text);
  route.query = `id=${chatId}`;
  await mount(<ChatScreen />);
  await settle();
  await act(async () => atEnd(false));
}
/** A finger, which the page may hold back. */
const tap = async (target: Element) => { await act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); }); await settle(); };
const named = (name: string) => [...document.querySelectorAll("button")].filter(({ textContent }) => textContent === name);

describe("the place of a reader in a room", () => {
  const cyAndAna = (): [Person, string][] => [[cy, "c1"], [cy, "c2"], [server.ana, "a1"], [cy, "c3"], [server.ana, "a2"], [server.ana, "a3"], [server.ana, "a4"]];
  const lose = async () => { await server.world.set(cy.accountId, { consent: "withdrawn" }); await again(); };

  it("stays when messages above it go, and when they come back, also where that takes a name or brings one", async () => {
    await open(...cyAndAna());
    scrolled = 500;
    const before = endOf("a2");
    await lose();
    expect([rows().length, endOf("a2")]).toEqual([4, before]);
    // Now a1 is the first on the screen, and c3 comes back between the two.
    scrolled = 0;
    const first = endOf("a1");
    await server.world.set(cy.accountId, { consent: "given" });
    await again();
    expect([rows().length, endOf("a1")]).toEqual([7, first]);
  });

  it("stays after a block too, and for the keyboard it is the next message", async () => {
    await open(...cyAndAna());
    scrolled = 420;
    const before = endOf("a2");
    row("c3").querySelector<HTMLElement>("[aria-expanded]")!.focus();
    await server.world.block(server.bo, cy);
    await again();
    expect([rows().length, endOf("a2"), document.activeElement]).toEqual([4, before, row("a2")]);
  });

  it.each([1, INBOX_PAGE])("holds a tap back right after something above it went, because what is under the finger may have moved: %i before it", async (before) => {
    const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
    // In a long room as many older ones come in at the top, so neither the number of messages nor the newest one tells.
    await open(...Array.from({ length: before }, (_, n): [Person, string] => [server.ana, `a${n}`]), [cy, "c1"], [server.bo, "mine"], [server.ana, "last"]);
    await click(row("mine").querySelector("[aria-expanded]")!);
    now.mockReturnValue(20_000);
    await lose();
    await tap(named("Delete")[0]);
    expect(server.sent.filter(({ command }) => command.kind === "delete")).toEqual([]);
    now.mockReturnValue(21_000);
    await tap(named("Delete")[0]);
    expect(server.sent.filter(({ command }) => command.kind === "delete")).toHaveLength(1);
  });
});

describe("what the reader is told of in a room", () => {
  const news = () => [...document.querySelectorAll("button")].map(({ textContent }) => textContent).filter((words) => words?.includes("new message"));
  it("is no message that has gone again, also when the next one comes", async () => {
    await open([server.ana, "a1"]);
    await tell(cy, "c1");
    await again();
    expect(news()).toEqual(["1 new message"]);
    await server.world.block(cy, server.bo);
    await again();
    expect(news()).toEqual([]);
    const { messageId } = await tell(server.ana, "a2");
    await again();
    expect(news()).toEqual(["1 new message"]);
    await click(button("1 new message"));
    expect(document.activeElement?.getAttribute("data-message")).toBe(messageId);
    expect(news()).toEqual([]);
  });

  it("says whose a message was that was removed", async () => {
    const { messageId } = await tell(cy, "Oops");
    await run(server.world, cy, { kind: "delete", messageId });
    await open([server.ana, "a1"]);
    expect(rows().map(({ textContent }) => textContent)).toEqual([expect.stringMatching(/^CyThis message was removed/), expect.stringContaining("a1")]);
  });
});

describe("a block or a mute under a message in a room", () => {
  async function part(how: "Block" | "Mute instead", answer?: Response) {
    await open([cy, "c1"], [server.ana, "a1"]);
    if (document.body.textContent?.includes("Show earlier messages")) await click(button("Show earlier messages"));
    await settle();
    await click(row("c1").querySelector("[aria-expanded]")!);
    await click(button("Block or mute"));
    await settle();
    await (how === "Block" ? server.world.block(server.bo, cy) : server.world.mute(server.bo, cy));
    if (answer) {
      const answers = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (url, init) => (url === "/api/pilot/safety" ? answer : answers(url, init)));
    }
    const reads = server.reads.length;
    await pressInSheet(how);
    return () => server.reads.slice(reads).filter((view) => view === "chat").length;
  }

  it.each(["Block", "Mute instead"] as const)("takes the messages away once the sheet is closed (%s)", async (how) => {
    await part(how);
    await pressInSheet("Close");
    await settle();
    expect(rows().map(({ textContent }) => textContent?.includes("a1"))).toEqual([true]);
  });

  it("takes away those too that one answer doesn't reach", async () => {
    await tell(cy, "very old");
    for (let n = 0; n < INBOX_PAGE; n += 1) await tell(server.ana, `a${n}`);
    await part("Block");
    expect(rows().some(({ textContent }) => textContent?.includes("very old"))).toBe(true);
    await pressInSheet("Close");
    await settle();
    expect(rows().map(({ textContent }) => textContent).filter((words) => /very old|c1/.test(words ?? ""))).toEqual([]);
    expect(rows()).toHaveLength(INBOX_PAGE + 1);
  });

  it("reads the room again also when it isn't known if that was done", async () => {
    const reads = await part("Block", new Response("<html>", { status: 502 }));
    await pressInSheet("Not now");
    expect([reads(), rows().length]).toEqual([1, 1]);
  });
});
