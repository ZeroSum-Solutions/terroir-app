import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { INBOX_PAGE } from "@/domains/pilot/inbox/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { alertText, button, pretendInbox, run, settle, write, type PretendInbox } from "../inbox-test-helpers";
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
    const said = () => page.querySelector('[role="status"].sr-only span')!;
    await scroll(false);
    const { messageId } = await say(chatId, "ana", "One");
    await again();
    const before = said();
    await say(chatId, "ana", "Two");
    await again();
    // The same words in the same place would be said only once.
    expect(said().textContent).toBe(before.textContent);
    expect(said()).not.toBe(before);
    await press("2 new messages");
    expect(document.activeElement?.getAttribute("data-message")).toBe(messageId);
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
    server.nextRead = [new Response("<html>", { status: 502 })];
    await press("Show earlier messages");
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
    server.nextRead = [new Response("<html>", { status: 502 })];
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
    await press("Say yes");
    expect(page.textContent).not.toContain("They can’t see if you have read this.");
    expect(buttons()).toContain("Leave chat");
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
