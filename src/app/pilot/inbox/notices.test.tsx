import { existsSync } from "node:fs";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { INBOX_PAGE, NOTICE_KINDS, type NoticeKind } from "@/domains/pilot/inbox/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { button, pretendInbox, run, settle, typeInto, write, type PretendInbox } from "./inbox-test-helpers";
import { MyInbox } from "./my-inbox";
import { noticeWords } from "./notice-words";

const route = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(route.query), useRouter: () => ({}) }));

let server: PretendInbox;
beforeEach(async () => {
  route.query = "view=notices";
  server = await pretendInbox();
});
afterEach(async () => {
  await cleanup();
  vi.useRealTimers();
  // The page remembers whose it was.
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open() {
  const page = await mount(<MyInbox />);
  await settle();
  return page;
}
/**
 * The server holds pages of this list with so many rows each. An empty one leads on as well: what stood there is hidden from the
 * reader now. `sizes` can be changed in between, and there is no answer while it is null.
 */
function pagesOf(...sizes: number[]) {
  const answers = vi.mocked(fetch).getMockImplementation()!;
  const pages = { sizes: sizes as number[] | null, reads: 0 };
  const idOf = (page: number, row: number) => `00000000-0000-4000-8000-${String(page * 100 + row).padStart(12, "0")}`;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    const asked = new URL(String(url), "http://test").searchParams;
    if (asked.get("view") !== "notices") return answers(url, init);
    pages.reads += 1;
    if (pages.sizes === null) throw new TypeError("Failed to fetch");
    const page = Number(asked.get("after") ?? 0);
    const rows = Array.from({ length: pages.sizes[page] }, (_, row) => ({
      noticeId: idOf(page, row), kind: "offer_closed", by: null, aboutId: idOf(page, row), opensId: idOf(page, row), at: "2026-12-26T12:00:00.000000Z", isNew: false,
    }));
    return Response.json({ version: 1, accountId: server.bo.accountId, view: "notices", rows, next: page + 1 < pages.sizes.length ? String(page + 1) : null });
  });
  return pages;
}
/** Gives each tab a place as a screen would that has room for so many letters on a line, and none while the page is hidden. */
function drawTabs(letters: number) {
  const placeOf = (tab: Element) => {
    let [left, line] = [0, 0];
    if (tab.closest("[hidden]")) return { left, line };
    for (const one of document.querySelectorAll("nav a")) {
      const width = one.textContent!.length;
      if (left + width > letters) [left, line] = [0, line + 1];
      if (one === tab) break;
      left += width;
    }
    return { left, line };
  };
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) { return placeOf(this).left; });
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return placeOf(this).line * 48; });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return this.matches("nav") && !this.closest("[hidden]") ? (placeOf(this).line + 1) * 48 : 0; });
}
const comeBack = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
const rows = () => [...document.querySelectorAll("li")].map((row) => row.textContent ?? "");
/** Which are marked as new, for the eye and in words that a screen reader says. */
const areNew = () => [...document.querySelectorAll("li a")].map((link) => link.querySelector("[data-unread] > .sr-only:not([aria-hidden])")?.textContent === "New: ");
const spoken = () => document.querySelector("section [aria-live=polite]")?.textContent;
/** The words that have the focus. A browser gives it to none without a tabindex, and the tests do. */
const focusedWords = () => (document.activeElement?.getAttribute("tabindex") === "-1" ? document.activeElement.textContent : null);
const tabs = () => [...document.querySelectorAll("nav a")].map((link) => link.textContent);
const waiting = async () => { const answer = await server.world.reader(server.bo.accountId).read({ view: "counts" }); return answer.ok ? answer.value.notices : null; };
const follows = async (displayName: string) => server.world.notify({ to: server.bo, by: await server.world.join({ displayName }), kind: "followed" });

describe("what a notice says", () => {
  const id = crypto.randomUUID();
  const pages = { post: "/pilot/feed/post", club: "/pilot/clubs/club", club_event: "/pilot/clubs/event", producer_page: "/pilot/producers", listing: "/pilot/market/listing" };
  const heard = new Set<string>();
  it.each(Object.keys(NOTICE_KINDS) as NoticeKind[])("says %s in words of its own, and leads to a page that there is", (kind) => {
    const { by, opens } = NOTICE_KINDS[kind];
    const person = { state: "member" as const, memberId: id, handle: "ana_test", displayName: "Ana" };
    const said = noticeWords({ noticeId: id, kind, by: by === "named" ? person : null, aboutId: id, opensId: opens === null ? null : id, at: "2026-12-26T12:00:00.000000Z", isNew: true });
    expect(said.name).toBe(by === "named" ? "Ana" : null);
    expect(said.words).toMatch(by === "named" ? /^[a-z]/ : /^[A-Z]/);
    const [path, query] = said.href.split("?");
    expect(path).toBe(opens === null ? "/pilot/people" : pages[opens as keyof typeof pages]);
    expect(existsSync(`src/app${path}/page.tsx`)).toBe(true);
    expect(heard).not.toContain(said.words);
    heard.add(said.words);
    // The yes and the no to a request are with the others that wait, and not on the page of who asks.
    expect(query).toBe(kind === "follow_asked" ? undefined : `id=${id}`);
  });
});

describe("the list of notices", () => {
  it("lists them newest first, each with the way to what it is about", async () => {
    await follows("Ana");
    const club = (await server.world.addThing("club"))!;
    await server.world.notify({ to: server.bo, kind: "club_let_in", about: club, opens: club });
    const page = await open();
    expect(rows()[0]).toMatch(/^New: A club you asked to join let you in/);
    expect(rows()[1]).toMatch(/^New: Ana follows you now/);
    expect(page.querySelector("li a")?.getAttribute("href")).toBe(`/pilot/clubs/club?id=${club}`);
  });

  it("tells the server once that they were seen, and keeps the new ones marked while the page is open", async () => {
    await follows("Ana");
    await follows("Cai");
    await open();
    await comeBack();
    expect(server.sent.map(({ command }) => command.kind)).toEqual(["notices_seen"]);
    expect(await waiting()).toBe(0);
    expect(areNew()).toEqual([true, true]);
    await follows("Dee");
    await comeBack();
    expect(rows()[0]).toMatch(/^New: Dee/);
    expect(areNew()).toEqual([true, true, true]);
    expect(server.sent).toHaveLength(2);
    await cleanup();
    await open();
    expect(areNew()).toEqual([false, false, false]);
    expect(server.sent).toHaveLength(2);
  });

  it("tells nothing from a tab that is not shown, and counts them until then", async () => {
    await follows("Ana");
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await open();
    expect(rows()).toHaveLength(1);
    expect(await waiting()).toBe(1);
    expect(server.sent).toEqual([]);
    hidden.mockReturnValue(false);
    await comeBack();
    expect(await waiting()).toBe(0);
  });

  it("tells nothing while the page is hidden because nobody can say who is signed in", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await follows("Ana");
    const page = await mount(<MyInbox />);
    await wait(100);
    expect(await waiting()).toBe(0);
    const answers = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => (url === "/api/pilot/account" ? new Response(null, { status: 502 }) : answers(url, init)));
    await act(async () => requestPilotVisibilityCheck());
    await wait(100);
    expect(page.querySelector("section")?.closest("[hidden]")).toBeTruthy();
    await follows("Cai");
    await wait(11_000);
    expect([rows().length, await waiting()]).toEqual([2, 1]);
    vi.mocked(fetch).mockImplementation(answers);
    await click(button("Try again"));
    await wait(100);
    expect([page.querySelector("section")?.closest("[hidden]"), areNew(), await waiting()]).toEqual([null, [true, true], 0]);
  });

  it("waits with that while a search hides a new one", async () => {
    await follows("Ana");
    await follows("Anouk");
    const page = await open(), search = page.querySelector<HTMLInputElement>("input[type=search]");
    await typeInto(search, "an");
    await follows("Zoe");
    await comeBack();
    expect([rows().length, tabs().at(-1), server.sent.length, await waiting()]).toEqual([2, "Notices1 new", 1, 1]);
    await typeInto(search, "");
    await settle();
    expect([rows().length, tabs().at(-1), server.sent.length, await waiting()]).toEqual([3, "Notices", 2, 0]);
  });

  it("tells the server again when the answer was lost", async () => {
    await follows("Ana");
    server.next = ["lost"];
    await open();
    expect(await waiting()).toBe(1);
    await comeBack();
    expect(await waiting()).toBe(0);
  });

  it("reads further down", async () => {
    for (let n = 0; n < INBOX_PAGE + 2; n += 1) await follows(`Person ${n}`);
    await open();
    expect(rows()).toHaveLength(INBOX_PAGE);
    await click(button("Show earlier notices"));
    await settle();
    expect(rows()).toHaveLength(INBOX_PAGE + 2);
    // One mark says how far somebody has seen, so what comes from further down is not new any more.
    expect(document.activeElement?.textContent).toMatch(/^Person 1 follows you now/);
  });

  it("says when there are none", async () => {
    const page = await open();
    expect(page.textContent).toContain("No notices.");
    expect(page.querySelector("button")).toBeNull();
  });

  it("has a tab that counts the new ones until they were seen", async () => {
    await follows("Ana");
    await follows("Cai");
    route.query = "";
    await open();
    expect(tabs()).toEqual(["Chats", "Requests", "Notices2 new"]);
    expect(server.reads).not.toContain("notices");
    await cleanup();
    route.query = "view=notices";
    const page = await open();
    expect(tabs()).toEqual(["Chats", "Requests", "Notices"]);
    expect(page.querySelector('[aria-current="page"]')?.getAttribute("href")).toBe("/pilot/inbox?view=notices");
    expect(areNew()).toEqual([true, true]);
  });

  it("offers no report of a message there, which belongs to the chats", async () => {
    expect((await open()).textContent).not.toContain("Report a message");
    await cleanup();
    for (const query of ["", "view=requests"]) {
      route.query = query;
      expect((await open()).textContent).toContain("Report a message that is gone");
      await cleanup();
    }
  });

  describe("when a count comes or goes", () => {
    beforeEach(async () => {
      await follows("Ana");
      vi.spyOn(performance, "now").mockReturnValue(1_000_000);
    });
    const aSecondLater = () => vi.mocked(performance.now).mockReturnValue(performance.now() + 1_000);
    /** So many more people write for the first time, and the page reads that a second later. */
    async function ask(count: number) {
      for (let n = 0; n < count; n += 1) await write(server.world, await server.world.join(), server.bo, "Hello");
      aSecondLater();
      await comeBack();
    }
    /** Which of the two takes a tap now. */
    async function takers() {
      const taken = { list: false, tab: false };
      for (const [name, where] of [["list", "li a"], ["tab", "nav a:last-child"]] as const) {
        const link = document.querySelector(where)!;
        const hear = (event: Event) => { taken[name] = true; event.preventDefault(); };
        link.addEventListener("click", hear);
        await act(async () => { link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); });
        link.removeEventListener("click", hear);
      }
      return taken;
    }

    // The three tabs are 37 letters while one person waits, and 38 with eleven.
    it.each([
      ["a tab after it was shifted", 60, { list: true, tab: false }],
      ["a tab went to the next line, and the list down", 37, { list: false, tab: false }],
      ["nothing moved", null, { list: true, tab: true }],
    ])("lets go of a tap on what has just moved: %s", async (_what, letters, taken) => {
      if (letters !== null) drawTabs(letters);
      await open();
      await ask(1);
      await ask(10);
      expect(tabs()).toEqual(["Chats", "Requests11 waiting for you", "Notices"]);
      expect(await takers()).toEqual(taken);
      aSecondLater();
      expect(await takers()).toEqual({ list: true, tab: true });
    });

    it("takes a tap at once after the page was hidden for the account to be checked, when nothing has moved", async () => {
      drawTabs(60);
      await open();
      await ask(1);
      aSecondLater();
      let wasHidden = false;
      const watch = new MutationObserver(() => { wasHidden ||= document.querySelector("nav")?.closest("[hidden]") != null; });
      watch.observe(document.body, { subtree: true, attributes: true });
      await comeBack();
      watch.disconnect();
      expect([wasHidden, await takers()]).toEqual([true, { list: true, tab: true }]);
    });

    it.each([
      ["a count that came is held back", false, { list: true, tab: false }],
      ["a turn of the phone is not", true, { list: true, tab: true }],
    ])("knows what has changed while the page was hidden: %s", async (_what, isTurned, taken) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      drawTabs(60);
      await mount(<MyInbox />);
      await wait(100);
      aSecondLater();
      const answers = vi.mocked(fetch).getMockImplementation()!;
      let answer = () => {};
      vi.mocked(fetch).mockImplementation(async (url, init) => {
        if (url === "/api/pilot/account") await new Promise<void>((done) => { answer = done; });
        return answers(url, init);
      });
      await act(async () => requestPilotVisibilityCheck());
      if (isTurned) {
        drawTabs(15);
        await act(async () => { window.dispatchEvent(new Event("resize")); });
      } else for (let n = 0; n < 10; n += 1) await write(server.world, await server.world.join(), server.bo, "Hello");
      await wait(11_000);
      expect([document.querySelector("nav")!.closest("[hidden]") !== null, tabs()[1]]).toEqual([true, isTurned ? "Requests" : "Requests10 waiting for you"]);
      answer();
      await wait(100);
      expect([document.querySelector("nav")!.closest("[hidden]"), await takers()]).toEqual([null, taken]);
    });

    it("knows where they stand after the phone was turned", async () => {
      drawTabs(60);
      await open();
      await ask(1);
      // On the narrow screen each of the last two has a line of its own, and no count changes that.
      drawTabs(26);
      await act(async () => { window.dispatchEvent(new Event("resize")); });
      await ask(10);
      expect(await takers()).toEqual({ list: true, tab: true });
    });

    it("knows where they stand when they come back after a refusal", async () => {
      drawTabs(60);
      await open();
      await ask(1);
      const answer = await server.world.reader(server.bo.accountId).read({ view: "requests" }), asked = answer.ok ? answer.value.rows[0] : null;
      await server.world.set(server.bo.accountId, { ageConfirmed: false });
      await comeBack();
      expect(tabs()).toEqual([]);
      await run(server.world, server.bo, { kind: "leave", chatId: asked!.chatId, onlyRequest: true });
      await server.world.set(server.bo.accountId, { ageConfirmed: true });
      aSecondLater();
      await comeBack();
      expect(tabs()).toEqual(["Chats", "Requests", "Notices"]);
      expect((await takers()).tab).toBe(true);
      await ask(1);
      expect(await takers()).toEqual({ list: true, tab: false });
    });
  });

  it("reads on by itself past pages that are empty, to the first that has rows", async () => {
    const pages = pagesOf(0, 0, 2, 3);
    await open();
    expect([rows().length, pages.reads]).toEqual([2, 3]);
    expect(button("Show earlier notices")).toBeTruthy();
  });

  it("reads on past them for a press too, and goes on at the first one that came", async () => {
    pagesOf(2, 0, 0, 3, 1);
    await open();
    await click(button("Show earlier notices"));
    await settle();
    expect(rows()).toHaveLength(5);
    expect(document.activeElement).toBe(document.querySelectorAll("li")[2]);
  });

  it("stops after a few of them, goes on from there when asked, and loses nothing when all of it is read again", async () => {
    const pages = pagesOf(2, 0, 0, 0, 0, 0, 3);
    await open();
    await click(button("Show earlier notices"));
    await settle();
    expect([rows().length, pages.reads, document.activeElement]).toEqual([2, 6, button("Show earlier notices")]);
    await click(button("Show earlier notices"));
    await settle();
    expect(rows()).toHaveLength(5);
    await comeBack();
    expect(rows()).toHaveLength(5);
  });

  it("reads on by itself when what was on the page is hidden meanwhile", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const pages = pagesOf(2, 3);
    await mount(<MyInbox />);
    await wait(100);
    expect(rows()).toHaveLength(2);
    pages.sizes = [0, 3];
    await wait(11_000);
    expect(rows()).toHaveLength(3);
  });

  it("says that there may be more when it has only met empty pages, and goes on at the words when there is none", async () => {
    const pages = pagesOf(0, 0, 0, 0, 0, 0, 0);
    const page = await open();
    expect(pages.reads).toBe(5);
    expect(page.textContent).toContain("Nothing newer to show.");
    expect(page.textContent).not.toContain("No notices.");
    await click(button("Show earlier notices"));
    await settle();
    expect(page.querySelector("section button")).toBeNull();
    expect(focusedWords()).toMatch(/^No notices\./);
    // Somebody does something now, and the words go with the focus on them.
    pages.sizes = [1];
    await comeBack();
    expect(document.activeElement).toBe(document.querySelector("li"));
  });

  it("doesn't say that there are none while a search is open and older ones may follow", async () => {
    const pages = pagesOf(2, 3);
    const page = await open();
    await typeInto(page.querySelector<HTMLInputElement>("input[type=search]"), "offer");
    expect([rows().length, spoken()]).toEqual([2, "Showing 2 of 2 loaded notices"]);
    pages.sizes = [0, 0, 0, 0, 0, 0, 3];
    await comeBack();
    expect([rows().length, spoken()]).toEqual([0, "Nothing newer to show."]);
    expect(page.textContent).not.toContain("No notices.");
    pages.sizes = null;
    await comeBack();
    expect(page.textContent).toMatch(/couldn’t load this/);
    expect([rows().length, spoken(), page.textContent?.includes("Nothing newer")]).toEqual([0, "", false]);
    pages.sizes = [0];
    await comeBack();
    expect(spoken()).toMatch(/^No notices\./);
  });

  it("doesn't say that there are none beside the words that it couldn't read them", async () => {
    const pages = pagesOf(0);
    const page = await open();
    expect(page.textContent).toContain("No notices.");
    pages.sizes = null;
    await comeBack();
    expect(page.textContent).toMatch(/couldn’t load this/);
    expect(page.textContent).not.toContain("No notices.");
    pages.sizes = [0];
    await comeBack();
    expect(page.textContent).toContain("No notices.");
  });

  it("goes on at the words when the only one that is there is taken back", async () => {
    const ana = await server.world.join({ displayName: "Ana" });
    await server.world.notify({ to: server.bo, by: ana, kind: "followed" });
    await open();
    document.querySelector<HTMLElement>("li a")!.focus();
    await server.world.forgetNotice({ to: server.bo, by: ana, kind: "followed" });
    await comeBack();
    expect(focusedWords()).toMatch(/^No notices\./);
  });

  it("goes on at the words after a second try finds none", async () => {
    server.nextRead = [new Response("<html>", { status: 502 }), new Response("<html>", { status: 502 })];
    await open();
    await click(button("Try again"));
    await settle();
    expect(focusedWords()).toMatch(/^No notices\./);
  });

  it("goes on at the first one after a second try finds some", async () => {
    const pages = pagesOf();
    pages.sizes = null;
    await open();
    pages.sizes = [3];
    await click(button("Try again"));
    await settle();
    expect([rows().length, document.activeElement]).toEqual([3, document.querySelector("li")]);
  });

  it("goes on at the search when what comes doesn't match it either", async () => {
    pagesOf(2, 3);
    const page = await open(), search = page.querySelector<HTMLInputElement>("input[type=search]");
    await typeInto(search, "nothing like it");
    button("Show earlier notices").focus();
    await click(button("Show earlier notices"));
    await settle();
    expect([rows().length, page.textContent?.includes("Show earlier notices"), document.activeElement]).toEqual([0, false, search]);
  });

  it("goes on at what is there when the one with the focus goes, or the search field", async () => {
    const people = [];
    for (const displayName of ["Ana", "Bea", "Cai"]) people.push(await server.world.join({ displayName }));
    for (const by of people) await server.world.notify({ to: server.bo, by, kind: "followed" });
    const page = await open(), search = page.querySelector<HTMLInputElement>("input[type=search]")!;
    await typeInto(search, "ana");
    document.querySelector<HTMLElement>("li a")!.focus();
    await server.world.forgetNotice({ to: server.bo, by: people[0], kind: "followed" });
    await comeBack();
    expect([rows().length, focusedWords()]).toEqual([0, "No loaded notice matches this search."]);
    await typeInto(search, "");
    search.focus();
    await server.world.forgetNotice({ to: server.bo, by: people[1], kind: "followed" });
    await comeBack();
    expect([page.querySelector("input"), document.activeElement]).toEqual([null, document.querySelector("li")]);
  });

  it("goes on at the words when all go while the search field has the focus", async () => {
    const pages = pagesOf(2);
    const page = await open();
    page.querySelector<HTMLInputElement>("input[type=search]")!.focus();
    pages.sizes = [0];
    await comeBack();
    expect(focusedWords()).toMatch(/^No notices\./);
  });

  it("goes on at the words after a second try while a search matches none, and at the one that is left once it is cleared", async () => {
    const pages = pagesOf(2);
    const page = await open();
    await typeInto(page.querySelector<HTMLInputElement>("input[type=search]"), "nothing like it");
    pages.sizes = null;
    await comeBack();
    pages.sizes = [1];
    button("Try again").focus();
    await click(button("Try again"));
    await settle();
    expect(focusedWords()).toBe("No loaded notice matches this search.");
    await click(button("Clear search"));
    expect([page.querySelector("input"), document.activeElement]).toEqual([null, document.querySelector("li")]);
  });

  it("goes on at the last one when nothing comes after it", async () => {
    pagesOf(3, 0);
    await open();
    await click(button("Show earlier notices"));
    await settle();
    expect(document.activeElement).toBe([...document.querySelectorAll("li")].at(-1));
  });
});
