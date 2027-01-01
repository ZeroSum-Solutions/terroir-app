import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { INBOX_PAGE, INBOX_REFUSALS } from "@/domains/pilot/inbox/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { alertText, button, escapeForSure, pressInSheet, pretendInbox, run, sendReportSlowly, settle, typeInto, write, type PretendInbox } from "../inbox-test-helpers";
import { ChatScreen } from "./open-chat";

const route = vi.hoisted(() => ({ query: "", replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(route.query), useRouter: () => ({ replace: route.replace }) }));

let server: PretendInbox;
/** Whether the newest message is on the screen, as the browser would say it. */
let scroll: (...isAtEnd: boolean[]) => Promise<void>;
const toEnd = vi.fn<() => void>();

beforeEach(async () => {
  route.replace.mockClear();
  server = await pretendInbox();
  const watching = new Set<(...isAtEnd: boolean[]) => void>();
  // The links on the page watch themselves as well. Only the mark at the end is a plain part of the page.
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class {
    tell: (...isAtEnd: boolean[]) => void = () => undefined;
    constructor(private heard: (entries: { isIntersecting: boolean }[]) => void) {}
    observe(target: Element) {
      if (target.tagName !== "DIV") return;
      this.tell = (...isAtEnd) => this.heard(isAtEnd.map((isIntersecting) => ({ isIntersecting })));
      watching.add(this.tell);
      this.tell(true);
    }
    unobserve() {}
    disconnect() { watching.delete(this.tell); }
  });
  scroll = async (...isAtEnd) => { await act(async () => watching.forEach((tell) => tell(...isAtEnd))); await settle(); };
  toEnd.mockClear();
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(toEnd);
});
afterEach(async () => {
  await cleanup();
  vi.useRealTimers();
  // The page remembers whose it was.
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(id: string) {
  route.query = `id=${id}`;
  const page = await mount(<ChatScreen />);
  await settle();
  return page;
}
const press = async (name: string) => { await click(button(name)); await settle(); };
const buttons = () => [...document.querySelectorAll("button")].map((one) => one.getAttribute("aria-label") ?? one.textContent);
/** The words of each message, without its time. */
const messages = () => [...document.querySelectorAll("[data-message]")].map((one) => (one.querySelector("[class*=bubble]") ?? one.firstElementChild!).textContent);
/** The clock of the page, once it is there. */
async function openWithClock(id: string) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  route.query = `id=${id}`;
  await mount(<ChatScreen />);
  await wait(100);
  return wait;
}
/** The page reads again, as it does by itself. */
const again = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
/** A chat that both have said yes to, with nothing in it yet. */
const talk = () => server.world.openChat(server.ana, server.bo);
const say = (chatId: string, by: "ana" | "bo", text: string) =>
  run(server.world, server[by], { kind: "send", to: { kind: "chat", chatId }, text, wine: null, photos: [] });

const failure = () => new Response("<html>", { status: 502 });
/** What is said to somebody who can't see the page. */
const said = () => [...document.querySelectorAll('[role="status"].sr-only')].map((one) => one.textContent).join("");
const focused = () => document.activeElement?.closest("[data-message]")?.getAttribute("data-message");

describe("reading a chat", () => {
  it("shows who wrote what, oldest first, with the wine and the photos, and says what the other has seen", async () => {
    const chatId = await talk();
    const wine = await server.world.addWine({ producer: "Clos Exemple", name: "Les Terrasses", vintage: 2019 });
    const photos = [{ mediaId: await server.world.addPhoto(server.ana.accountId), description: "The label" }];
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Taste this", wine, photos });
    const mine = await say(chatId, "bo", "I will");
    const page = await open(chatId);
    expect(messages()).toEqual(["Ana: Taste thisClos Exemple, Les Terrasses, 2019", "You: I will"]);
    expect(page.querySelector("img")?.getAttribute("alt")).toBe("The label");
    expect(page.querySelector(`a[href="/pilot/wines?id=${wine.wineId}&edition=${wine.editionId}"]`)).not.toBeNull();
    expect(page.querySelector("h2 a")?.getAttribute("href")).toBe(`/pilot/people?id=${server.ana.memberId}`);
    expect(page.textContent).not.toContain("Seen");
    await run(server.world, server.ana, { kind: "seen", chatId, messageId: mine.messageId });
    await again();
    expect(page.querySelector(`[data-message="${mine.messageId}"]`)?.textContent).toContain("Seen");
    expect(toEnd).toHaveBeenCalled();
  });

  it("works out a time once, and again on the next day and in another time zone", async () => {
    const chatId = await talk();
    await say(chatId, "ana", "Hello");
    const wait = await openWithClock(chatId);
    const day = () => document.querySelector("ol li")?.textContent;
    vi.setSystemTime("2026-12-26T14:00:00Z");
    await wait(5_000);
    expect(day()).toBe("Today");
    const [real, reads] = [Intl.DateTimeFormat, server.reads.length];
    const made = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (...how) { return new real(...how); });
    await wait(5_000);
    expect(server.reads.length).toBeGreaterThan(reads);
    expect(made).not.toHaveBeenCalled();
    // In another time zone it is another time.
    vi.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(new Date().getTimezoneOffset() - 60);
    await wait(5_000);
    expect(made).toHaveBeenCalled();
    vi.setSystemTime("2026-12-27T14:00:00Z");
    await wait(5_000);
    expect(day()).toBe("Yesterday");
  });

  it("reads further back on demand, and as far back again when it is read anew", async () => {
    const chatId = await talk();
    const said = Array.from({ length: INBOX_PAGE + 3 }, (_, index) => `Ana: Message ${index}`);
    for (const text of said) await say(chatId, "ana", text.slice(5));
    await open(chatId);
    expect(messages()).toEqual(said.slice(3));
    const [{ messageId }] = (await server.world.reader(server.bo.accountId).read({ view: "chat", id: chatId }).then((answer) => (answer.ok ? answer.value.messages : [])));
    await press("Show earlier messages");
    expect(messages()).toEqual(said);
    expect(buttons()).not.toContain("Show earlier messages");
    expect(document.activeElement?.getAttribute("data-message")).toBe(messageId);
    await again();
    expect(messages()).toEqual(said);
  });

  it("tells the server what was seen, only once the newest message is on the screen", async () => {
    const chatId = await talk();
    const { messageId } = await say(chatId, "ana", "Hello");
    await scroll(false);
    route.query = `id=${chatId}`;
    await mount(<ChatScreen />);
    await scroll(false);
    server.sent = [];
    await say(chatId, "ana", "Are you there?");
    await again();
    expect(server.sent).toEqual([]);
    await scroll(true);
    const seen = server.sent.map(({ command }) => command);
    expect(seen).toMatchObject([{ kind: "seen", chatId }]);
    expect(seen[0]).not.toMatchObject({ messageId });
    await again();
    expect(server.sent).toHaveLength(1);
  });

  it.each([["got no answer", 2], ["was refused", 1]])("tells it again when that %s: %i in all", async (what, times) => {
    const chatId = await talk();
    await say(chatId, "ana", "Hello");
    server.next = [what === "was refused" ? Response.json({ code: "SAFETY_SLOW_DOWN", message: "x" }, { status: INBOX_REFUSALS.SAFETY_SLOW_DOWN.status }) : "lost"];
    await open(chatId);
    await again();
    await again();
    expect(server.sent).toHaveLength(times);
  });

  it("tells it also of somebody the reader has muted, who would notice, and never of a request", async () => {
    const chatId = await talk();
    const { messageId } = await say(chatId, "ana", "Hello");
    await server.world.mute(server.bo, server.ana);
    await open(chatId);
    await say(chatId, "bo", "Hi");
    await again();
    expect(server.sent.map(({ command }) => command)).toEqual([{ kind: "seen", chatId, messageId }]);
    await cleanup();
    server.sent = [];
    await open((await write(server.world, await server.world.join(), server.bo, "May I?")).chatId);
    expect(server.sent).toEqual([]);
  });

  it("follows the newest message while the reader is at the end, and goes to their own from further up", async () => {
    const chatId = await talk();
    await say(chatId, "ana", "Hello");
    await open(chatId);
    toEnd.mockClear();
    await say(chatId, "ana", "One");
    await again();
    expect(toEnd).toHaveBeenCalled();
    expect(buttons()).not.toContain("1 new message");
    await scroll(false);
    toEnd.mockClear();
    await typeInto(document.querySelector("textarea"), "Mine");
    expect(toEnd).not.toHaveBeenCalled();
    await press("Send");
    expect(toEnd).toHaveBeenCalled();
  });

  it("knows where the reader is from the last of several reports", async () => {
    const chatId = await talk();
    await say(chatId, "ana", "Hello");
    await open(chatId);
    await scroll(true, false);
    toEnd.mockClear();
    await say(chatId, "ana", "One");
    await again();
    expect([toEnd.mock.calls.length, buttons().includes("1 new message")]).toEqual([0, true]);
    await scroll(false, true);
    expect(buttons()).not.toContain("1 new message");
  });

  it("leaves a reader who is further up where they are, and says that something new came", async () => {
    const chatId = await talk();
    await say(chatId, "ana", "Hello");
    const page = await open(chatId);
    await scroll(false);
    toEnd.mockClear();
    await say(chatId, "ana", "Are you there?");
    await again();
    expect(toEnd).not.toHaveBeenCalled();
    expect(page.textContent).toContain("New message from Ana");
    await press("1 new message");
    expect(toEnd).toHaveBeenCalledTimes(1);
    await scroll(true);
    expect(buttons()).not.toContain("1 new message");
  });

  it("puts the keyboard at the first new message, and says each time that one came", async () => {
    const chatId = await talk();
    await say(chatId, "ana", "Hello");
    await open(chatId);
    const line = () => document.querySelector('[role="status"].sr-only span')!;
    await scroll(false);
    const { messageId } = await say(chatId, "ana", "One");
    await again();
    const before = line();
    await say(chatId, "ana", "Two");
    await again();
    // The same words in the same place would be said only once.
    expect(line().textContent).toBe(before.textContent);
    expect(line()).not.toBe(before);
    await press("2 new messages");
    expect(focused()).toBe(messageId);
    expect(buttons()).not.toContain("2 new messages");
  });

  it("begins at the first of the new messages when they don't all fit on the screen", async () => {
    const chatId = await talk();
    await say(chatId, "ana", "Hello");
    await open(chatId);
    await scroll(false);
    const { messageId } = await say(chatId, "ana", "One");
    await say(chatId, "ana", "Two");
    await again();
    const places: (string | null)[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) { places.push(this.getAttribute("data-message")); });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -900, 300, 1200));
    await press("2 new messages");
    expect(places).toEqual([null, messageId]);
  });

  it("says and moves nothing when messages leave the page, or come back to it", async () => {
    const chatId = await talk();
    await say(chatId, "bo", "Mine");
    await say(chatId, "ana", "Hers");
    await open(chatId);
    await scroll(false);
    toEnd.mockClear();
    await server.world.set(server.ana.accountId, { consent: "withdrawn" });
    await again();
    expect(messages()).toEqual(["You: Mine"]);
    await server.world.set(server.ana.accountId, { consent: "given" });
    await again();
    expect(messages()).toEqual(["You: Mine", "Ana: Hers"]);
    expect([said(), toEnd.mock.calls.length, buttons().filter((words) => words?.includes("new message"))]).toEqual(["", 0, []]);
    // One that was taken back before it was read here is none either, whoever wrote it.
    for (const by of ["ana", "bo"] as const) {
      const { messageId } = await say(chatId, by, "Oops");
      await run(server.world, server[by], { kind: "delete", messageId });
      await again();
      expect([said(), buttons().filter((words) => words?.includes("new message"))]).toEqual(["", []]);
    }
    expect(messages()).toHaveLength(4);
    await say(chatId, "ana", "News");
    await again();
    expect(said()).toBe("New message from Ana");
    // A name that is hidden now stands nowhere, and is no news when it comes back.
    for (const nameHidden of [true, false]) {
      await server.world.set(server.ana.accountId, { nameHidden });
      await again();
      expect(said()).toBe("");
    }
  });

  it("leaves a reader who is further up where they are when a message of their own arrives", async () => {
    const chatId = await talk();
    await say(chatId, "ana", "Hello");
    await open(chatId);
    await scroll(false);
    toEnd.mockClear();
    await say(chatId, "bo", "From my phone");
    await again();
    expect([said(), toEnd.mock.calls.length]).toEqual(["Your message was sent", 0]);
    expect(buttons().join()).not.toContain("new message");
  });

  it("moves nothing while something is open on a message, and says that a new one came", async () => {
    const chatId = await talk();
    await say(chatId, "bo", "Never mind");
    await open(chatId);
    await press("More about your message");
    toEnd.mockClear();
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 5_000, 300, 20));
    await say(chatId, "ana", "What?");
    await again();
    expect(toEnd).not.toHaveBeenCalled();
    expect(buttons()).toContain("1 new message");
    // It is below the screen, so nobody has seen it, and the reader goes on where they were once they are done.
    expect(server.sent).toEqual([]);
    await press("Not now");
    const { messageId } = await say(chatId, "ana", "Bo?");
    await again();
    expect(toEnd).not.toHaveBeenCalled();
    expect(buttons()).toContain("2 new messages");
    await scroll(false);
    await scroll(true);
    expect(server.sent.map(({ command }) => command)).toEqual([{ kind: "seen", chatId, messageId }]);
  });

  it("goes on at the newest message after a second try, and at the button when that fails too", async () => {
    const chatId = await talk();
    const { messageId } = await say(chatId, "ana", "Hello");
    await open(chatId);
    server.nextRead = [failure(), failure()];
    await again();
    button("Try again").focus();
    await press("Try again");
    expect(document.activeElement).toBe(button("Try again"));
    await press("Try again");
    expect(focused()).toBe(messageId);
  });

  it("tells the server nothing from a tab that is not shown", async () => {
    const chatId = await talk();
    await say(chatId, "ana", "Hello");
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await open(chatId);
    expect(messages()).toEqual(["Ana: Hello"]);
    expect(server.sent).toEqual([]);
  });

  it("keeps the place of what is being read when the earlier messages come above it", async () => {
    const chatId = await talk();
    for (let index = 0; index < INBOX_PAGE + 3; index += 1) await say(chatId, "ana", `Message ${index}`);
    await open(chatId);
    // Each message is 100 high.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return new DOMRect(0, [...document.querySelectorAll("[data-message]")].indexOf(this) * 100, 300, 100);
    });
    const scrollBy = vi.spyOn(window, "scrollBy").mockImplementation(() => undefined);
    await press("Show earlier messages");
    expect(scrollBy.mock.calls).toEqual([[{ top: 300, behavior: "instant" }]]);
  });

  it("takes nobody out of the field when the earlier messages come", async () => {
    const chatId = await talk();
    for (let index = 0; index < INBOX_PAGE + 3; index += 1) await say(chatId, "ana", `Message ${index}`);
    await open(chatId);
    let arrive = () => {};
    server.nextRead = [new Promise((done) => { arrive = () => done(null); })];
    await press("Show earlier messages");
    document.querySelector("textarea")!.focus();
    arrive();
    await settle();
    expect(messages()).toHaveLength(INBOX_PAGE + 3);
    expect(document.activeElement).toBe(document.querySelector("textarea"));
  });

  it("says why the earlier messages didn't come for as long as nothing else is known", async () => {
    const chatId = await talk();
    for (let index = 0; index < INBOX_PAGE + 3; index += 1) await say(chatId, "ana", `Message ${index}`);
    const wait = await openWithClock(chatId);
    server.nextRead = Array.from({ length: 4 }, failure);
    await click(button("Show earlier messages"));
    await wait(9_000);
    expect(server.nextRead.length).toBeLessThan(3);
    const alerts = [...document.querySelectorAll('[role="alert"]')];
    expect(alerts.map((one) => one.textContent)).toEqual(["We couldn’t load this. Check the connection, then try again."]);
    expect(alerts[0].compareDocumentPosition(document.querySelector("ol")!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it.each(["got no answer", "came while a sheet was open", "was stopped by a press on the earlier messages"])("takes away an old message that was deleted, also when the read of the whole page %s", async (why) => {
    const chatId = await talk();
    const { messageId } = await say(chatId, "ana", "Old secret");
    for (let index = 0; index < 2 * INBOX_PAGE + 3; index += 1) await say(chatId, "ana", `Message ${index}`);
    const wait = await openWithClock(chatId);
    for (let count = 0; count < (why.startsWith("was") ? 1 : 2); count += 1) { await click(button("Show earlier messages")); await wait(100); }
    const old = await server.world.reader(server.bo.accountId).read({ view: "chat", id: chatId });
    if (!old.ok) throw new Error(old.refusal);
    const target = why.startsWith("was") ? document.querySelector("[data-message]")!.getAttribute("data-message")! : messageId;
    const isThere = () => document.querySelector(`[data-message="${target}"]`)?.textContent?.includes("This message was removed") === false;
    expect(isThere()).toBe(true);
    await run(server.world, server.ana, { kind: "delete", messageId: target });
    if (why.startsWith("got")) server.nextRead = [failure()];
    if (why.startsWith("came")) { await click(button("Block or mute")); await wait(100); }
    let arrive = () => {};
    if (why.startsWith("was")) server.nextRead = [new Promise((done) => { arrive = () => done(null); })];
    await act(async () => requestPilotVisibilityCheck());
    await wait(100);
    if (why.startsWith("came")) await act(async () => [...document.querySelectorAll<HTMLElement>("dialog[open] button")].find((one) => one.textContent === "Not now")!.click());
    if (why.startsWith("was")) { await click(button("Show earlier messages")); arrive(); }
    await wait(5_000);
    expect(isThere()).toBe(false);
    expect(alertText()).toBeNull();
  });

  it("takes away an old message that was deleted on the other device by itself, and reads the whole page no more often than it must", async () => {
    const chatId = await talk();
    const { messageId } = await say(chatId, "ana", "Old secret");
    for (let index = 0; index < 2 * INBOX_PAGE; index += 1) await say(chatId, "ana", `Message ${index}`);
    const wait = await openWithClock(chatId);
    for (let count = 0; count < 2; count += 1) { await click(button("Show earlier messages")); await wait(100); }
    expect(messages()).toContain("Ana: Old secret");
    await wait(35_000);
    await run(server.world, server.ana, { kind: "delete", messageId });
    server.reads = [];
    await wait(61_000);
    expect(messages()).not.toContain("Ana: Old secret");
    // About fifteen polls, and two of them went back over the three pages.
    expect(server.reads.length).toBeLessThan(22);
  });

  it("reads no more than the newest messages while a sheet is open, whatever it owes", async () => {
    const chatId = await talk();
    for (let index = 0; index < INBOX_PAGE + 3; index += 1) await say(chatId, "ana", `Message ${index}`);
    const wait = await openWithClock(chatId);
    await click(button("Show earlier messages"));
    await wait(100);
    await click(button("Block or mute"));
    await act(async () => requestPilotVisibilityCheck());
    await wait(100);
    const before = server.reads.length;
    await wait(9_000);
    expect(server.reads.length - before).toBe(2);
  });

  it("asks more slowly when nobody touches the page, and still asks", async () => {
    const chatId = await talk();
    const wait = await openWithClock(chatId);
    await wait(150_000);
    await say(chatId, "ana", "Are you there?");
    const before = server.reads.length;
    await wait(31_000);
    expect(messages()).toEqual(["Ana: Are you there?"]);
    expect(server.reads.length - before).toBeLessThanOrEqual(2);
  });

  it("lets the earlier messages come, however long they take, and says when they didn't", async () => {
    const chatId = await talk();
    for (let index = 0; index < INBOX_PAGE + 3; index += 1) await say(chatId, "ana", `Message ${index}`);
    await open(chatId);
    server.nextRead = [failure()];
    await press("Show earlier messages");
    expect(document.activeElement).toBe(button("Show earlier messages"));
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "One more", wine: null, photos: [] });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await wait(5_000);
    expect(alertText()).toBe("We couldn’t load this. Check the connection, then try again.");
    let arrive = () => {};
    server.nextRead = [new Promise((done) => { arrive = () => done(null); })];
    await click(button("Show earlier messages"));
    await wait(9_000);
    arrive();
    await wait(100);
    expect(messages()).toHaveLength(INBOX_PAGE + 4);
    expect(alertText()).toBeNull();
  });

  it("keeps what it shows when an answer doesn't come, and says so", async () => {
    const chatId = await talk();
    await say(chatId, "ana", "Hello");
    await open(chatId);
    server.nextRead = [failure()];
    await again();
    expect(messages()).toEqual(["Ana: Hello"]);
    expect(alertText()).toBe("We couldn’t load this. Check the connection, then try again. What you see here may be old.");
    await press("Try again");
    expect(alertText()).toBeNull();
  });

  it.each(["", "id=7", `id=${crypto.randomUUID()}`])("has a way on when there is no such chat, and one to a report (%s)", async (query) => {
    route.query = query;
    const page = await mount(<ChatScreen />);
    await settle();
    expect(page.textContent).toContain("We can’t find that chat");
    expect([...page.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual(["/pilot/inbox", "/pilot/inbox?view=received"]);
  });
});

describe("who may read a chat", () => {
  it("takes it off the page as soon as somebody else is signed in, and asks again who that is", async () => {
    const chatId = await talk();
    await say(chatId, "ana", "Only for Bo");
    const wait = await openWithClock(chatId);
    expect(messages()).toEqual(["Ana: Only for Bo"]);
    const asked = () => vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/pilot/account").length;
    const before = asked();
    // This window doesn't hear of it, and to somebody else the chat was never there.
    server.signedIn = (await server.world.join()).accountId;
    await wait(5_000);
    expect(messages()).toEqual([]);
    expect(asked()).toBeGreaterThan(before);
  });

  it("asks each time who is signed in once the chat has gone, and keeps what the same person was reading", async () => {
    const chatId = await talk();
    await say(chatId, "ana", "Abuse");
    const wait = await openWithClock(chatId);
    await server.world.block(server.ana, server.bo);
    server.reads = [];
    await wait(13_000);
    expect(messages()).toEqual(["Ana: Abuse"]);
    expect(server.reads.filter((view) => view === "counts").length).toBeGreaterThan(1);
    // Somebody else signs in, in another window of the same browser.
    server.signedIn = (await server.world.join({ displayName: "Cai" })).accountId;
    await wait(5_000);
    expect(messages()).toEqual([]);
  });

  it.each(["blocked", "left"])("shows nothing of an earlier profile's chat to a new one on the same account, also in a chat that was %s", async (how) => {
    const chatId = await talk();
    await say(chatId, "ana", "Only for the old profile");
    await say(chatId, "bo", "And mine");
    const page = await open(chatId);
    if (how === "blocked") {
      await server.world.block(server.ana, server.bo);
      await again();
      expect(messages()).toEqual(["Ana: Only for the old profile", "You: And mine"]);
    }
    // Closed and joined again on another device. The sign-in is the same.
    await server.world.close(server.bo.accountId);
    await server.world.join({ accountId: server.bo.accountId });
    await again();
    expect(messages()).toEqual([]);
    expect(page.textContent).toContain("We can’t find that chat");
  });

  it("shows nothing of a request to an earlier profile", async () => {
    const { chatId } = await write(server.world, server.ana, server.bo, "Only for the old profile");
    await open(chatId);
    expect(messages()).toEqual(["Ana: Only for the old profile"]);
    await server.world.close(server.bo.accountId);
    await server.world.join({ accountId: server.bo.accountId });
    await again();
    expect(messages()).toEqual([]);
  });

  it("keeps the page of a request that is gone while its message can be reported, and no longer than that", async () => {
    const { chatId, messageId } = await write(server.world, server.ana, server.bo, "Rude");
    await open(chatId);
    await server.world.block(server.ana, server.bo);
    await again();
    expect(messages()).toEqual(["Ana: Rude"]);
    await run(server.world, server.ana, { kind: "delete", messageId });
    await again();
    expect(messages()).toEqual([]);
  });

  it("says that the chat is gone, keeps what was read, and goes on by itself once it is back", async () => {
    const chatId = await talk();
    await say(chatId, "ana", "Hello");
    const page = await open(chatId);
    await server.world.block(server.ana, server.bo);
    await again();
    expect(messages()).toEqual(["Ana: Hello"]);
    expect(page.textContent).toContain("This chat isn’t there any more. What you see stays until you close the page");
    await server.world.block(server.ana, server.bo, false);
    await again();
    expect(page.textContent).not.toContain("This chat isn’t there any more.");
  });

  it("shows a member without a current age answer one way on", async () => {
    const chatId = await talk();
    await server.world.set(server.bo.accountId, { ageConfirmed: false });
    const page = await open(chatId);
    expect([...page.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual(["/pilot/people/me"]);
  });

  it("tells the server again what was seen when that got no answer", async () => {
    const chatId = await talk();
    await say(chatId, "ana", "Hello");
    server.next = ["lost"];
    await open(chatId);
    await again();
    expect(server.sent.map(({ command }) => command.kind)).toEqual(["seen", "seen"]);
    await again();
    expect(server.sent).toHaveLength(2);
  });
});

describe("what a person can do about a chat", () => {
  it("deletes one's own message, after a second yes, and shows that something was there", async () => {
    const chatId = await talk();
    await say(chatId, "bo", "Never mind");
    await open(chatId);
    await press("More about your message");
    expect(document.body.textContent).toContain("Delete this message? It goes for both of you. They may have read it.");
    await press("Not now");
    expect(messages()).toEqual(["You: Never mind"]);
    expect(document.activeElement).toBe(button("More about your message"));
    await press("More about your message");
    await press("Delete");
    expect(messages()[0]).toMatch(/^You: This message was removed/);
    expect(document.activeElement?.hasAttribute("data-message")).toBe(true);
    expect(server.sent.filter(({ command }) => command.kind === "delete")).toHaveLength(1);
  });

  it("deletes one's own message in a chat that is gone, and shows it", async () => {
    const chatId = await talk();
    await say(chatId, "bo", "Never mind");
    await open(chatId);
    await server.world.block(server.ana, server.bo);
    await again();
    await press("More about your message");
    await press("Delete");
    expect(messages()[0]).toMatch(/^You: This message was removed/);
  });

  it("shows no message as deleted before the server has said so", async () => {
    const chatId = await talk();
    await say(chatId, "bo", "Never mind");
    await open(chatId);
    // Nothing is read again after this, so nothing would put it right.
    await server.world.block(server.ana, server.bo);
    await again();
    await press("More about your message");
    server.next = ["lost"];
    await press("Delete");
    expect(messages()).toEqual(["You: Never mind"]);
    expect(alertText()).toMatch(/don’t know if this was saved/);
  });

  it("reports the message that the button stands at, and goes back to the list after a block", async () => {
    const chatId = await talk();
    await say(chatId, "ana", "Hello");
    const { messageId } = await say(chatId, "ana", "Abuse");
    await open(chatId);
    const more = document.querySelector<HTMLElement>(`[data-message="${messageId}"] button`)!;
    await click(more);
    await press("Report this message");
    await click(document.querySelector("dialog[open] input[type=radio]")!);
    await pressInSheet("Send report");
    expect(server.safety).toMatchObject([{ kind: "report", item: { kind: "message", id: messageId } }]);
    await pressInSheet("Close");
    await press("Block or mute");
    await pressInSheet("Block");
    expect(route.replace).not.toHaveBeenCalled();
    await pressInSheet("Close");
    expect(server.safety.at(-1)).toEqual({ kind: "block", memberId: server.ana.memberId });
    expect(route.replace).toHaveBeenCalledWith("/pilot/inbox");
  });

  it.each(["the message is deleted", "the chat ends, and it is an old message"])("keeps a report open with its words when %s, and catches up after it", async (why) => {
    const isOld = why.startsWith("the chat");
    const chatId = await talk();
    const { messageId } = await say(chatId, "ana", "Abuse");
    if (isOld) for (let index = 0; index < INBOX_PAGE; index += 1) await say(chatId, "ana", `Message ${index}`);
    const wait = await openWithClock(chatId);
    const tap = async (name: string) => { await click(button(name)); await wait(500); };
    if (isOld) await tap("Show earlier messages");
    await click(document.querySelector(`[data-message="${messageId}"] button`)!);
    let arrive = () => {};
    // One read is on its way when the sheet opens, and others would follow.
    server.nextRead = [new Promise((done) => { arrive = () => done(null); })];
    await wait(4_000);
    await tap("Report this message");
    await typeInto(document.querySelector("dialog[open] textarea"), "They have done this before");
    await run(server.world, server.ana, isOld ? { kind: "leave", chatId, onlyRequest: false } : { kind: "delete", messageId });
    arrive();
    await wait(20_000);
    await act(async () => requestPilotVisibilityCheck());
    await wait(500);
    expect(document.querySelector<HTMLTextAreaElement>("dialog[open] textarea")?.value).toBe("They have done this before");
    await act(async () => [...document.querySelectorAll<HTMLElement>("dialog[open] button")].find((one) => one.textContent === "Not now")!.click());
    await wait(5_000);
    if (isOld) expect(document.body.textContent).toContain("You can read this chat, but you can’t write in it now.");
    else expect(messages()[0]).toMatch(/^Ana: This message was removed/);
  });

  it("reports somebody else's message, also when the chat has just gone from the inbox", async () => {
    const chatId = await talk();
    await say(chatId, "ana", "Abuse");
    const page = await open(chatId);
    await server.world.block(server.ana, server.bo);
    await again();
    expect(messages()).toEqual(["Ana: Abuse"]);
    expect(page.textContent).toContain("This chat isn’t there any more.");
    expect(buttons()).not.toContain("Leave chat");
    await press("More about the message from Ana");
    expect(buttons()).toContain("Report this message");
    // It goes on by itself once the chat is back.
    await server.world.block(server.ana, server.bo, false);
    await again();
    expect(page.textContent).not.toContain("This chat isn’t there any more.");
  });

  it("keeps what was typed in a report while the button for it is away", async () => {
    const chatId = await talk();
    await say(chatId, "ana", "Hello");
    await open(chatId);
    const note = () => document.querySelector<HTMLTextAreaElement>("dialog[open] textarea");
    await press("More about the message from Ana");
    await press("Report this message");
    await typeInto(note(), "They have done this before");
    await pressInSheet("Not now");
    await press("More about the message from Ana");
    expect(button("Report this message").closest("[hidden]")).not.toBeNull();
    await press("More about the message from Ana");
    expect(button("Report this message").closest("[hidden]")).toBeNull();
    await press("Report this message");
    expect(note()?.value).toBe("They have done this before");
  });

  it("says why a no changed nothing when the yes was given somewhere else", async () => {
    const { chatId } = await write(server.world, server.ana, server.bo, "Hello");
    await open(chatId);
    await press("Say no");
    await run(server.world, server.bo, { kind: "accept", chatId });
    const why = () => document.body.textContent.split("You answered this already, so nothing was changed.").length - 1;
    let arrive = () => {};
    server.nextRead = [new Promise((done) => { arrive = () => done(null); })];
    await press("Say no");
    expect(why()).toBe(1);
    arrive();
    await settle();
    expect(await server.world.reader(server.ana.accountId).read({ view: "chat", id: chatId })).toMatchObject({ ok: true, value: { chat: { state: "open" } } });
    expect(buttons()).toContain("Leave chat");
    expect(why()).toBe(1);
    await typeInto(document.querySelector("textarea"), "Hi Ana");
    await press("Send");
    expect(why()).toBe(0);
  });

  it("doesn't say of an open chat that its request isn't there, when that was so only for a moment", async () => {
    const { chatId } = await write(server.world, server.ana, server.bo, "Hello");
    await open(chatId);
    await server.world.block(server.ana, server.bo);
    await press("Say yes");
    expect(document.body.textContent).toContain("This chat isn’t there any more.");
    await server.world.block(server.ana, server.bo, false);
    await again();
    await press("Say yes");
    expect(buttons()).toContain("Leave chat");
    expect(document.body.textContent).not.toContain("isn’t there any more");
  });

  it.each([false, true])("answers a request in place, with a yes or a no (the keyboard has gone on: %s)", async (goesOn) => {
    const first = await write(server.world, server.ana, server.bo, "Hello");
    const page = await open(first.chatId);
    expect(page.textContent).toContain("They can’t see if you have read this.");
    expect(buttons()).not.toContain("Leave chat");
    let arrive = () => {};
    server.nextRead = [new Promise((done) => { arrive = () => done(null); })];
    await press("Say yes");
    // A no would end the chat for both by now.
    expect([button("Say yes").disabled, button("Say no").disabled]).toEqual([true, true]);
    // Somebody who went on in the meantime is left where they are.
    if (goesOn) button("Block or mute").focus();
    arrive();
    await settle();
    expect(page.textContent).not.toContain("They can’t see if you have read this.");
    expect(buttons()).toContain("Leave chat");
    expect(document.activeElement).toBe(goesOn ? button("Block or mute") : page.querySelector("textarea"));
    await cleanup();
    const cy = await server.world.join({ displayName: "Cy" });
    await open((await write(server.world, cy, server.bo, "Hello")).chatId);
    await press("Say no");
    await press("Say no");
    expect(route.replace).toHaveBeenCalledWith("/pilot/inbox?view=requests");
  });

  it.each([["Say no", "/pilot/inbox?view=requests"], ["Leave chat", "/pilot/inbox"]])("goes back after a slow \"%s\" only once a report that was started since is closed", async (name, list) => {
    const { chatId } = await write(server.world, server.ana, server.bo, "Hello");
    if (name === "Leave chat") await run(server.world, server.bo, { kind: "accept", chatId });
    await open(chatId);
    if (name === "Leave chat") await typeInto(document.querySelector("textarea"), "Never mind");
    let arrive = () => {};
    server.next = [new Promise((done) => { arrive = () => done(null); })];
    await press(name);
    await press(name);
    await click(document.querySelector("[data-message] button")!);
    await press("Report this message");
    arrive();
    await settle();
    await again();
    expect([document.querySelectorAll("dialog[open]").length, route.replace.mock.calls]).toEqual([1, []]);
    // What was written goes with the chat all the same.
    expect(document.body.textContent).not.toContain("Never mind");
    expect(sessionStorage).toHaveLength(0);
    expect(buttons()).not.toContain("Leave chat");
    await pressInSheet("Not now");
    expect(route.replace.mock.calls).toEqual([[list]]);
  });

  it("goes back after a slow no only once a report that is being sent has its answer, also after a few presses of Escape", async () => {
    await open((await write(server.world, server.ana, server.bo, "Hello")).chatId);
    let arrive = () => {};
    server.next = [new Promise((done) => { arrive = () => done(null); })];
    await press("Say no");
    await press("Say no");
    await press("More about the message from Ana");
    await press("Report this message");
    const answerReport = await sendReportSlowly();
    arrive();
    await settle();
    await escapeForSure();
    expect([route.replace.mock.calls, document.querySelector("dialog[open]")?.textContent?.includes("Sending…")]).toEqual([[], true]);
    await answerReport();
    await pressInSheet("Close");
    expect(route.replace.mock.calls).toEqual([["/pilot/inbox?view=requests"]]);
  });

  it("leaves after a second yes, with the report offered first, and goes back to the list", async () => {
    const chatId = await talk();
    await say(chatId, "ana", "Hello");
    const page = await open(chatId);
    await press("Leave chat");
    expect(page.textContent).toContain("report it first");
    await press("Not now");
    expect(document.activeElement).toBe(button("Leave chat"));
    await press("Leave chat");
    expect(route.replace).not.toHaveBeenCalled();
    await press("Leave chat");
    expect(route.replace).toHaveBeenCalledWith("/pilot/inbox");
  });

  it("takes nobody back who went somewhere else before the answer", async () => {
    await open(await talk());
    await press("Leave chat");
    let arrive = () => {};
    server.next = [new Promise((done) => { arrive = () => done(null); })];
    await press("Leave chat");
    await cleanup();
    arrive();
    await settle();
    expect(server.sent.map(({ command }) => command.kind)).toEqual(["leave"]);
    expect(route.replace).not.toHaveBeenCalled();
  });

  it("asks for no answer to a request that isn't there any more", async () => {
    await open((await write(server.world, server.ana, server.bo, "Hello")).chatId);
    await server.world.block(server.ana, server.bo);
    await again();
    expect(buttons().join()).not.toContain("Say");
  });

  it("promises no answer to a message that was taken back, from a person who can't be reached", async () => {
    const { chatId, messageId } = await write(server.world, server.bo, server.ana, "Hello");
    await run(server.world, server.bo, { kind: "delete", messageId });
    await server.world.setAudience(server.ana, "only_me");
    const page = await open(chatId);
    expect(page.textContent).toContain("You can’t write to them now.");
    expect(page.textContent).not.toContain("once they do");
  });

  it("says how a chat stands that waits or has ended", async () => {
    const { chatId } = await write(server.world, server.bo, server.ana, "Hello");
    const page = await open(chatId);
    expect(page.textContent).toContain("They haven’t answered yet.");
    // A no reads the same.
    await run(server.world, server.ana, { kind: "leave", chatId, onlyRequest: false });
    await again();
    expect(page.textContent).toContain("They haven’t answered yet.");
    await cleanup();
    const ended = await server.world.openChat(server.ana, server.bo);
    await say(ended, "ana", "Goodbye");
    await server.world.close(server.ana.accountId);
    expect((await open(ended)).textContent).toContain("you can’t write in it now");
    expect(messages()).toEqual(["You: Hello", "Former member: Goodbye"]);
    expect(buttons()).not.toContain("Block or mute");
    await cleanup();
    const cy = await server.world.join();
    const empty = await server.world.openChat(cy, server.bo);
    await run(server.world, cy, { kind: "leave", chatId: empty, onlyRequest: false });
    expect((await open(empty)).textContent).toMatch(/There is nothing to show here\.You can’t write in this chat now\./);
  });
});
