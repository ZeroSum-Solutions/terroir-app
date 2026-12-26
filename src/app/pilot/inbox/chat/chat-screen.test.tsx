import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { INBOX_PAGE } from "@/domains/pilot/inbox/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { alertText, button, pressInSheet, pretendInbox, run, settle, typeInto, write, type PretendInbox } from "../inbox-test-helpers";
import { ChatScreen } from "./open-chat";

const route = vi.hoisted(() => ({ query: "", replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(route.query), useRouter: () => ({ replace: route.replace }) }));

let server: PretendInbox;
/** Whether the newest message is on the screen, as the browser would say it. */
let scroll: (isAtEnd: boolean) => Promise<void>;
const toEnd = vi.fn<() => void>();

beforeEach(async () => {
  route.replace.mockClear();
  server = await pretendInbox();
  const watching = new Set<(isAtEnd: boolean) => void>();
  // The links on the page watch themselves as well. Only the mark at the end is a plain part of the page.
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class {
    tell: (isAtEnd: boolean) => void = () => undefined;
    constructor(private heard: (entries: { isIntersecting: boolean }[]) => void) {}
    observe(target: Element) {
      if (target.tagName !== "DIV") return;
      this.tell = (isIntersecting) => this.heard([{ isIntersecting }]);
      watching.add(this.tell);
      this.tell(true);
    }
    unobserve() {}
    disconnect() { watching.delete(this.tell); }
  });
  scroll = async (isAtEnd) => { await act(async () => watching.forEach((tell) => tell(isAtEnd))); await settle(); };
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
/** The page reads again, as it does by itself. */
const again = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
/** A chat that both have said yes to, with nothing in it yet. */
const talk = () => server.world.openChat(server.ana, server.bo);
const say = (chatId: string, by: "ana" | "bo", text: string) =>
  run(server.world, server[by], { kind: "send", to: { kind: "chat", chatId }, text, wine: null, photos: [] });

const failure = () => new Response("<html>", { status: 502 });
/** What is said to somebody who can't see the page. */
const said = () => document.querySelector('[role="status"].sr-only')?.textContent;
const focused = () => document.activeElement?.closest("[data-message]")?.getAttribute("data-message");

describe("reading a chat", () => {
  it("shows who wrote what, oldest first, with the wine and the photos, and says what the other has seen", async () => {
    const chatId = await talk();
    const wine = await server.world.addWine({ producer: "Clos Exemple", name: "Les Terrasses", vintage: 2019 });
    const photos = [{ mediaId: await server.world.addPhoto(server.ana.accountId), description: "The label" }];
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Taste this", wine, photos });
    const mine = await say(chatId, "bo", "I will");
    const page = await open(chatId);
    expect(messages()).toEqual(["Ana: Taste thisClos Exemple Les Terrasses 2019", "You: I will"]);
    expect(page.querySelector("img")?.getAttribute("alt")).toBe("The label");
    expect(page.querySelector(`a[href="/pilot/wines?id=${wine.wineId}&edition=${wine.editionId}"]`)).not.toBeNull();
    expect(page.querySelector("h2 a")?.getAttribute("href")).toBe(`/pilot/people?id=${server.ana.memberId}`);
    expect(page.textContent).not.toContain("Seen");
    await run(server.world, server.ana, { kind: "seen", chatId, messageId: mine.messageId });
    await again();
    expect(page.querySelector(`[data-message="${mine.messageId}"]`)?.textContent).toContain("Seen");
    expect(toEnd).toHaveBeenCalled();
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
    const page = await open(chatId);
    const line = () => page.querySelector('[role="status"].sr-only span')!;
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
    await say(chatId, "ana", "News");
    await again();
    expect(said()).toBe("New message from Ana");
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

  it.each(["", "id=7", `id=${crypto.randomUUID()}`])("has one way on when there is no such chat (%s)", async (query) => {
    route.query = query;
    const page = await mount(<ChatScreen />);
    await settle();
    expect(page.textContent).toContain("We can’t find that chat");
    expect([...page.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual(["/pilot/inbox"]);
  });
});

describe("who may read a chat", () => {
  it("takes it off the page as soon as somebody else is signed in, and asks again who that is", async () => {
    const chatId = await talk();
    await say(chatId, "ana", "Only for Bo");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    route.query = `id=${chatId}`;
    await mount(<ChatScreen />);
    await wait(100);
    expect(messages()).toEqual(["Ana: Only for Bo"]);
    const asked = () => vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/pilot/account").length;
    const before = asked();
    server.nextRead = Array.from({ length: 6 }, () => Response.json({ code: "ACCOUNT_CHANGED", message: "x" }, { status: 409 }));
    await wait(5_000);
    expect(messages()).toEqual([]);
    expect(asked()).toBeGreaterThan(before);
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
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const tap = async (name: string) => { await click(button(name)); await wait(500); };
    route.query = `id=${chatId}`;
    await mount(<ChatScreen />);
    await wait(100);
    if (isOld) await tap("Show earlier messages");
    await click(document.querySelector(`[data-message="${messageId}"] button`)!);
    let arrive = () => {};
    // One read is on its way when the sheet opens, and others would follow.
    server.nextRead = [new Promise((done) => { arrive = () => done(null); })];
    await wait(4_000);
    await tap("Report this message");
    await typeInto(document.querySelector("dialog[open] textarea"), "They have done this before");
    await run(server.world, server.ana, isOld ? { kind: "leave", chatId } : { kind: "delete", messageId });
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

  it("answers a request in place, with a yes or a no", async () => {
    const first = await write(server.world, server.ana, server.bo, "Hello");
    const page = await open(first.chatId);
    expect(page.textContent).toContain("They can’t see if you have read this.");
    expect(buttons()).not.toContain("Leave chat");
    let arrive = () => {};
    server.nextRead = [new Promise((done) => { arrive = () => done(null); })];
    await press("Say yes");
    // A no would end the chat for both by now.
    expect([button("Say yes").disabled, button("Say no").disabled]).toEqual([true, true]);
    arrive();
    await settle();
    expect(page.textContent).not.toContain("They can’t see if you have read this.");
    expect(buttons()).toContain("Leave chat");
    expect(document.activeElement).toBe(page.querySelector("textarea"));
    await cleanup();
    const cy = await server.world.join({ displayName: "Cy" });
    await open((await write(server.world, cy, server.bo, "Hello")).chatId);
    await press("Say no");
    await press("Say no");
    expect(route.replace).toHaveBeenCalledWith("/pilot/inbox?view=requests");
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
    await run(server.world, server.ana, { kind: "leave", chatId });
    await again();
    expect(page.textContent).toContain("They haven’t answered yet.");
    await cleanup();
    const ended = await server.world.openChat(server.ana, server.bo);
    await say(ended, "ana", "Goodbye");
    await server.world.close(server.ana.accountId);
    expect((await open(ended)).textContent).toContain("you can’t write in it now");
    expect(messages()).toEqual(["You: Hello", "Former member: Goodbye"]);
    expect(buttons()).not.toContain("Block or mute");
  });
});
