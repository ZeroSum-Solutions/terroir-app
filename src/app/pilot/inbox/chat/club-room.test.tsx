import { act, useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { ChatList } from "../chat-list";
import { alertText, button, pressInSheet, pretendInbox, run, settle, typeInto, type PretendInbox } from "../inbox-test-helpers";
import { INBOX_PAGE } from "@/domains/pilot/inbox/port";

import { ChatScreen } from "./open-chat";

const route = vi.hoisted(() => ({ query: "", replace: vi.fn<(href: string) => void>() }));
const router = vi.hoisted(() => ({ replace: route.replace }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(route.query), useRouter: () => router }));

type Person = PretendInbox["ana"];
let server: PretendInbox;
let cy: Person;
let [clubId, chatId] = ["", ""];

/** Ana runs a club. Bo, who is signed in, and Cy are in it. */
beforeEach(async () => {
  route.replace.mockClear();
  server = await pretendInbox();
  const { world, ana, bo } = server;
  cy = await world.join({ handle: "cy_test", displayName: "Cy" });
  clubId = await world.startClub(ana, "Tuesday Tasters");
  for (const person of [bo, cy]) await world.enterClub(clubId, person);
  const answer = await world.reader(bo.accountId).read({ view: "room", clubId });
  if (!answer.ok) throw new Error(answer.refusal);
  chatId = answer.value.room.chatId;
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private heard: (entries: { isIntersecting: boolean }[]) => void) {}
    observe(target: Element) { if (target.tagName === "DIV") this.heard([{ isIntersecting: true }]); }
    unobserve() {}
    disconnect() {}
  });
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.useRealTimers();
  await cleanup();
  // The page remembers whose it was.
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const tell = (by: Person, text: string) => run(server.world, by, { kind: "send", to: { kind: "room", chatId, from: by.memberId }, text, wine: null, photos: [] });
async function open(query = `id=${chatId}`) {
  route.query = query;
  const page = await mount(<ChatScreen />);
  await settle();
  return page;
}
const press = async (name: string) => { await click(button(name)); await settle(); };
/** The page reads again, as it does by itself. */
const again = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
/** The name above each message, if there is one, and what the message says. */
const messages = () => [...document.querySelectorAll("[data-message]")].map((one) => [one.querySelector("[class*=writer]")?.textContent ?? null, one.querySelector("[class*=bubble]")?.textContent]);
/** The page where time goes by as the test says, so that it does what it does by itself. */
async function openTimed(query?: string) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  route.query = query ?? `id=${chatId}`;
  await mount(<ChatScreen />);
  await wait(100);
  return wait;
}
const focused = () => document.activeElement === document.body ? null : document.activeElement?.textContent;
const buttons = () => [...document.querySelectorAll("button")].map((one) => one.getAttribute("aria-label") ?? one.textContent ?? "");

describe("the room of a club", () => {
  it("names each writer once over what they wrote in a row, and leads to the club and to them", async () => {
    for (const [by, text] of [[cy, "One"], [cy, "Two"], [server.bo, "Three"], [cy, "Four"], [server.ana, "Five"]] as const) await tell(by, text);
    const page = await open();
    expect(messages()).toEqual([["Cy", "One"], [null, "Cy: Two"], [null, "You: Three"], ["Cy", "Four"], ["Ana", "Five"]]);
    expect(page.querySelector("h2 a")?.getAttribute("href")).toBe(`/pilot/clubs/club?id=${clubId}`);
    expect(page.querySelector("[class*=writer]")?.getAttribute("href")).toBe(`/pilot/people?id=${cy.memberId}`);
    expect(page.textContent).toContain("What you write here is for the people who are in the club now.");
    expect(buttons().filter((name) => /Leave|Block/.test(name))).toEqual([]);
    expect(buttons().filter((name) => name.startsWith("More about the message from Cy"))).toHaveLength(3);
    expect(page.textContent).not.toContain("Seen");
  });

  it("says to somebody who has just come in why they see nothing", async () => {
    await server.world.leaveClub(clubId, server.bo);
    await tell(cy, "One");
    await server.world.enterClub(clubId, server.bo);
    const page = await open();
    expect(messages()).toEqual([]);
    expect(page.textContent).toContain("What was written before you came into the club isn’t shown.");
  });

  it("shows no name that is hidden, and says it of each message of a former member, because there may be two", async () => {
    for (const text of ["One", "Two"]) await tell(cy, text);
    await server.world.set(cy.accountId, { nameHidden: true });
    const page = await open();
    const names = () => messages().map(([name]) => name);
    expect(names()).toEqual([expect.any(String), null]);
    expect(page.querySelector("a[class*=writer]")).toBeNull();
    expect(page.textContent).not.toContain("Cy");
    await server.world.close(cy.accountId);
    await again();
    expect(names()).toEqual([names()[0], names()[0]]);
    expect(names()[0]).toMatch(/\w/);
  });

  it("sends to the room from the profile that read it", async () => {
    await open();
    await typeInto(document.querySelector("textarea"), "Who brings the cheese?");
    await press("Send");
    expect(server.sent.find(({ command }) => command.kind === "send")?.command).toMatchObject({ to: { kind: "room", chatId, from: server.bo.memberId }, text: "Who brings the cheese?" });
    await again();
    expect(messages()).toEqual([[null, "You: Who brings the cheese?"]]);
  });

  it("says that something new is in the room, and that a message goes for everybody", async () => {
    await open();
    await tell(cy, "Hello");
    await again();
    expect([...document.querySelectorAll('[role="status"].sr-only')].map((one) => one.textContent).join("")).toContain("New message in Tuesday Tasters");
    await tell(server.bo, "Hi");
    await again();
    await press("More about your message");
    expect(document.querySelector('[aria-label="Delete this message?"]')?.textContent).toContain("It goes for everybody here. Some of them may have read it.");
  });

  it("can only be read once the club is closed", async () => {
    await tell(cy, "One");
    await server.world.closeClub(clubId);
    const page = await open();
    expect(messages()).toEqual([["Cy", "One"]]);
    expect(page.querySelector("textarea")).toBeNull();
    expect(page.textContent).toContain("This club is closed, so nobody can write here any more.");
    expect(page.textContent).not.toContain("for the people who are in the club now");
  });

  it("keeps what is on the page for a report when somebody puts the reader out", async () => {
    await tell(cy, "Something nasty");
    const page = await open();
    await server.world.leaveClub(clubId, server.bo, "others");
    await again();
    expect(messages()).toEqual([["Cy", "Something nasty"]]);
    expect(page.querySelector("textarea")).toBeNull();
    // The others still have it.
    expect(page.textContent).toContain("You aren’t in this room any more, or it isn’t there now. What you see stays until you close the page, so you can still report a message.");
    expect(page.textContent).not.toContain("for the people who are in the club now");
    await press("More about the message from Cy");
    expect(buttons().some((name) => name.startsWith("Report"))).toBe(true);
  });
});

describe("an open room that the reader isn’t in any more", () => {
  it.each([["nothing", ""], ["only what they wrote themselves and a message that was removed", " What you see stays until you close the page."]])("speaks of no report with %s on the page", async (what, stays) => {
    if (stays) {
      await run(server.world, cy, { kind: "delete", messageId: (await tell(cy, "One")).messageId });
      await tell(server.bo, "Two");
    }
    const page = await open();
    await server.world.leaveClub(clubId, server.bo, "others");
    await again();
    expect(messages()).toHaveLength(stays ? 2 : 0);
    expect(page.textContent).toMatch(new RegExp(`${stays ? "" : "There is nothing to show here\\."}You aren’t in this room any more, or it isn’t there now\\.${stays.replace(".", "\\.")}$`));
    expect(page.textContent).not.toContain("before you came into the club");
  });
});

describe("what goes from an open room, and what comes", () => {
  it.each(["withdraws their consent", "blocks the reader"])("lets go of what somebody wrote by itself once that person %s", async (what) => {
    await tell(cy, "One");
    await tell(server.ana, "Two");
    const wait = await openTimed();
    expect(messages()).toHaveLength(2);
    if (what === "blocks the reader") await server.world.block(cy, server.bo);
    else await server.world.set(cy.accountId, { consent: "withdrawn" });
    await wait(5_000);
    expect(messages()).toEqual([["Ana", "Two"]]);
  });

  it("has a way to block whoever wrote a message under it, also somebody whose name is hidden, and then they go", async () => {
    await tell(server.ana, "One");
    await tell(cy, "Two");
    await server.world.set(cy.accountId, { nameHidden: true });
    await open();
    await click([...document.querySelectorAll<HTMLElement>("[data-message]")][1].querySelector("[aria-expanded]")!);
    await press("Block or mute");
    await pressInSheet("Block");
    expect(server.safety).toEqual([{ kind: "block", memberId: cy.memberId }]);
    await server.world.block(server.bo, cy);
    await pressInSheet("Close");
    expect(messages()).toEqual([["Ana", "One"]]);
    expect(focused()).toContain("One");
  });

  it("has no such way for a former member, nor under what the reader wrote", async () => {
    await tell(cy, "One");
    await tell(server.bo, "Two");
    await server.world.close(cy.accountId);
    await open();
    for (const one of document.querySelectorAll<HTMLElement>("[data-message] [aria-expanded]")) await click(one);
    expect(buttons().filter((name) => /Report this|Block/.test(name))).toEqual(["Report this message"]);
  });

  it("says a name again on another day", async () => {
    await tell(cy, "One");
    await server.world.later(24);
    await tell(cy, "Two");
    await open();
    expect(messages()).toEqual([["Cy", "One"], ["Cy", "Two"]]);
  });

  it("keeps the place of what is read when older messages come, whose writer then takes the name away from it", async () => {
    for (let n = 0; n < INBOX_PAGE + 3; n += 1) await tell(cy, `Message ${n}`);
    await open();
    expect(messages()[0]).toEqual(["Cy", "Message 3"]);
    // Each message is 100 high, and 44 more with a name above it.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const height = (one: Element) => (one.querySelector("[class*=writer]") ? 144 : 100), all = [...document.querySelectorAll("[data-message]")];
      return new DOMRect(0, all.slice(0, all.indexOf(this)).reduce((sum, one) => sum + height(one), 0), 300, height(this));
    });
    const scrollBy = vi.spyOn(window, "scrollBy").mockImplementation(() => undefined);
    await press("Show earlier messages");
    expect(messages().slice(0, 4)).toEqual([["Cy", "Message 0"], [null, "Cy: Message 1"], [null, "Cy: Message 2"], [null, "Cy: Message 3"]]);
    expect(scrollBy.mock.calls).toEqual([[{ top: 300, behavior: "instant" }]]);
  });

  it("says that the club is closed also when nobody wrote in it", async () => {
    await server.world.closeClub(clubId);
    const page = await open();
    expect(page.textContent).toContain("This club is closed, so nobody can write here any more.");
  });
});

describe("the way from a club to its room", () => {
  it("goes to the room in place of this address", async () => {
    await open(`club=${clubId}`);
    expect(route.replace.mock.calls).toEqual([[`/pilot/inbox/chat?id=${chatId}`]]);
  });

  it("says who it is for to somebody who is not in the club, with the ways on", async () => {
    await server.world.leaveClub(clubId, server.bo);
    const page = await open(`club=${clubId}`);
    expect(page.textContent).toContain("You can’t open this room now. It is for the people who are in the club, or it isn’t there any more.");
    expect([...page.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual([`/pilot/clubs/club?id=${clubId}`, "/pilot/inbox", "/pilot/inbox?view=received"]);
    expect(route.replace).not.toHaveBeenCalled();
  });

  it("says what is wrong when there is no answer, and goes on with the next one", async () => {
    server.nextRead = [new Response("<html>", { status: 502 })];
    await open(`club=${clubId}`);
    expect(alertText()).toContain("We couldn’t load this.");
    await press("Try again");
    expect(route.replace).toHaveBeenCalledWith(`/pilot/inbox/chat?id=${chatId}`);
  });

  it("takes the second half of a double tap on that button for no press on the way that comes in its place", async () => {
    await server.world.leaveClub(clubId, server.bo);
    server.nextRead = [new Response("<html>", { status: 502 })];
    const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
    const page = await open(`club=${clubId}`);
    now.mockReturnValue(20_000);
    await press("Try again");
    const tapped = () => {
      const tap = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 });
      const went = vi.fn();
      page.addEventListener("click", went, { once: true });
      page.querySelector("a")!.addEventListener("click", (event) => event.preventDefault(), { once: true });
      page.querySelector("a")!.dispatchEvent(tap);
      page.removeEventListener("click", went);
      return went.mock.calls.length;
    };
    expect(tapped()).toBe(0);
    now.mockReturnValue(21_000);
    expect(tapped()).toBe(1);
  });

  it("tries again by itself, and the words that come take the place of the button", async () => {
    await server.world.leaveClub(clubId, server.bo);
    server.nextRead = [new Response("<html>", { status: 502 })];
    const wait = await openTimed(`club=${clubId}`);
    button("Try again").focus();
    await wait(6_000);
    expect(focused()).toContain("You can’t open this room now.");
  });

  it("says it plainly while there are no clubs, and doesn’t ask again and again", async () => {
    server.nextRead = [Response.json({ code: "not_ready", message: "x" }, { status: 503 })];
    const wait = await openTimed(`club=${clubId}`);
    expect(document.body.textContent).toBe("This part of Terroir is not ready yet.");
    expect(alertText()).toBeNull();
    await wait(30_000);
    expect(server.reads).toEqual(["room"]);
  });

  it("keeps what it said when it is asked again and there is no answer", async () => {
    await server.world.leaveClub(clubId, server.bo);
    const page = await open(`club=${clubId}`);
    server.nextRead = [new Response("<html>", { status: 502 })];
    await again();
    expect(server.reads).toEqual(["room", "room"]);
    expect(page.textContent).toContain("You can’t open this room now.");
    expect(alertText()).toBeNull();
  });

  it("asks who is here when the answer is for somebody else, and goes on for them", async () => {
    await server.world.leaveClub(clubId, server.bo);
    server.nextRead = [new Response("<html>", { status: 502 })];
    const wait = await openTimed(`club=${clubId}`);
    // Cy signed in from another tab, and this one wasn't told.
    server.signedIn = cy.accountId;
    await wait(6_000);
    expect(route.replace.mock.calls).toEqual([[`/pilot/inbox/chat?id=${chatId}`]]);
  });

  it("goes on at the newest message in the room", async () => {
    await tell(cy, "One");
    await tell(cy, "Two");
    let draw = () => {};
    function Tab() {
      const [, setCount] = useState(0);
      useEffect(() => { draw = () => setCount((count) => count + 1); }, []);
      return <ChatScreen />;
    }
    route.query = `club=${clubId}`;
    server.nextRead = [new Response("<html>", { status: 502 })];
    await mount(<Tab />);
    await settle();
    button("Try again").focus();
    await press("Try again");
    route.query = route.replace.mock.calls[0][0].split("?")[1];
    await act(async () => draw());
    await settle();
    expect(focused()).toContain("Two");
  });

  it("is another way for each club, also on the same page", async () => {
    const other = await server.world.startClub(cy, "Cellar Friends");
    let draw = () => {};
    function Tab() {
      const [, setCount] = useState(0);
      useEffect(() => { draw = () => setCount((count) => count + 1); }, []);
      return <ChatScreen />;
    }
    route.query = `club=${other}`;
    const page = await mount(<Tab />);
    await settle();
    expect(page.textContent).toContain("You can’t open this room now.");
    route.query = `club=${clubId}`;
    server.nextRead = [new Response("<html>", { status: 502 })];
    await act(async () => draw());
    await settle();
    expect(page.textContent).not.toContain("You can’t open this room now.");
    expect(alertText()).toContain("We couldn’t load this.");
  });

  it("asks anew for somebody else who signs in", async () => {
    await server.world.leaveClub(clubId, server.bo);
    await open(`club=${clubId}`);
    expect(route.replace).not.toHaveBeenCalled();
    server.signedIn = cy.accountId;
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await settle();
    expect(route.replace).toHaveBeenCalledWith(`/pilot/inbox/chat?id=${chatId}`);
  });

  it("isn't asked for a club without a right id", async () => {
    await open("club=x");
    expect(document.body.textContent).toContain("We can’t find that chat.");
    expect(server.reads).toEqual([]);
  });
});

describe("a room in the list of chats", () => {
  async function row() {
    await cleanup();
    await mount(<ChatList view="chats" accountId={server.bo.accountId} check={null} onAnswered={() => undefined} />);
    await settle();
    return document.querySelector(`[data-row="${chatId}"]`);
  }

  it("stands there once somebody has written in it, with who wrote last", async () => {
    expect(await row()).toBeNull();
    await tell(cy, "One");
    const first = await row();
    expect(first?.querySelector("a")?.getAttribute("href")).toBe(`/pilot/inbox/chat?id=${chatId}`);
    expect(first?.textContent).toMatch(/^Tuesday Tasters.*Cy: One1 newClub$/);
    await tell(server.bo, "Two");
    await server.world.closeClub(clubId);
    expect((await row())?.textContent).toMatch(/You: Two1 newClub · You can’t write here now$/);
  });

  it("names nobody for a last message that was removed", async () => {
    const { messageId } = await tell(cy, "One");
    await run(server.world, cy, { kind: "delete", messageId });
    expect((await row())?.textContent).toMatch(/^Tuesday Tasters.*This message was removed/);
    expect((await row())?.textContent).not.toContain("Cy");
  });
});
