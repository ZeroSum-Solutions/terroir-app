import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { INBOX_PAGE, INBOX_REFUSALS } from "@/domains/pilot/inbox/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { alertText, button, pretendInbox, run, settle, write, type PretendInbox } from "./inbox-test-helpers";
import { MyInbox } from "./my-inbox";

const route = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(route.query) }));

let server: PretendInbox;
beforeEach(async () => {
  route.query = "";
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
/** Whose row has the focus. A day may follow the name without a space, in some languages with a number first. */
const focusedName = () => document.activeElement?.querySelector("bdi")?.textContent;
const press = async (name: string) => { await click(button(name)); await settle(); };
const rows = () => [...document.querySelectorAll("li")].map((row) => row.textContent ?? "");
const tab = (label: string) => [...document.querySelectorAll("nav a")].find((one) => one.textContent?.startsWith(label))!;
const comeBack = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
const failure = () => new Response("<html>", { status: 502 });
/** Ana and Bo follow each other, so what they write is no request. */
const friends = async () => { await server.world.follow(server.ana, server.bo); await server.world.follow(server.bo, server.ana); };

/** The clock of the page, once it is there. */
async function openWithClock() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await mount(<MyInbox />);
  await wait(100);
  return wait;
}
/** The page, and what a press on one of its tabs does: the address is another one, and the page is drawn again. */
async function openWithTabs() {
  let turn = () => {};
  function Page() {
    const [, draw] = useState(0);
    turn = () => draw((count) => count + 1);
    return <MyInbox />;
  }
  await mount(<Page />);
  await settle();
  return async (label: string) => {
    route.query = tab(label).getAttribute("href")!.split("?")[1] ?? "";
    await act(async () => turn());
    await settle();
  };
}
const people = async (count: number) => { for (let n = 0; n < count; n += 1) await server.world.openChat(await server.world.join({ displayName: `Person ${n}` }), server.bo); };

describe("who the page is for", () => {
  it("sends a visitor to sign in, and reads nothing", async () => {
    server.signedIn = null;
    expect((await open()).querySelector("a")?.getAttribute("href")).toBe("/login");
    expect(server.reads).toEqual([]);
  });

  it.each([
    ["somebody who has not joined", "/pilot/people/join", async () => { server.signedIn = await server.world.addAccount(); }],
    ["a member without a current age answer", "/pilot/people/me", () => server.world.set(server.bo.accountId, { ageConfirmed: false })],
  ])("shows %s one way on, and no lists", async (_who, href, change) => {
    await change();
    const page = await open();
    expect([...page.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual([href]);
    expect(page.querySelectorAll("p")).toHaveLength(1);
  });

  it("opens as soon as that person has joined", async () => {
    server.signedIn = await server.world.addAccount();
    await open();
    await server.world.join({ accountId: server.signedIn });
    await comeBack();
    expect(document.body.textContent).toContain("No chats yet");
  });

  it("says once that the part is not ready", async () => {
    server.nextRead = [0, 1].map(() => Response.json({ code: "not_ready", message: "x" }, { status: 503 }));
    expect((await open()).textContent).toBe("This part of Terroir is not ready yet.");
  });

  it("never shows an answer that was made for somebody else", async () => {
    await friends();
    await write(server.world, server.bo, server.ana, "Only for Ana");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const page = await mount(<MyInbox />);
    await wait(100);
    expect(rows()).toHaveLength(1);
    // Ana signed in from another tab. This one still thinks that it is Bo's.
    const answer = await server.world.reader(server.ana.accountId).read({ view: "chats" });
    server.nextRead = Array.from({ length: 6 }, () => Response.json(answer.ok ? answer.value : null));
    await wait(11_000);
    expect(server.nextRead.length).toBeLessThan(6);
    expect(page.textContent).not.toContain("Only for Ana");
    expect(page.textContent).toContain("Someone else is signed in on this device now.");
  });

  it("drops one person's chats as soon as somebody else is here", async () => {
    await friends();
    await write(server.world, server.ana, server.bo, "Only for Bo");
    expect((await open()).textContent).toContain("Only for Bo");
    server.signedIn = (await server.world.join()).accountId;
    await comeBack();
    expect(document.body.textContent).not.toContain("Only for Bo");
    expect(document.body.textContent).toContain("No chats yet");
  });
});

describe("chats", () => {
  it("lists them newest first, with what is new, and leads to each", async () => {
    await friends();
    const cai = await server.world.join({ displayName: "Cai" });
    const { chatId } = await write(server.world, server.ana, server.bo, "First");
    await write(server.world, server.ana, server.bo, "Second");
    await write(server.world, server.bo, cai, "Hello Cai");
    const page = await open();
    expect(rows()).toHaveLength(2);
    expect(rows()[0]).toMatch(/^Cai.*You: Hello CaiWaiting for an answer$/);
    expect(rows()[1]).toMatch(/^Ana.*Second2 new$/);
    expect(page.querySelectorAll("li a")[1].getAttribute("href")).toBe(`/pilot/inbox/chat?id=${chatId}`);
    expect(tab("Chats").textContent).toBe("Chats1 with new messages");
    expect(tab("Chats").getAttribute("aria-current")).toBe("page");
  });

  it.each([
    ["a wine", async () => ({ wine: await server.world.addWine({ producer: "Clos Exemple", name: "Les Terrasses", vintage: 2019 }) }), "Clos Exemple Les Terrasses 2019"],
    ["a wine without a year", async () => ({ wine: await server.world.addWine({ producer: "Clos Exemple", name: "Brut", vintage: "non_vintage" as const }) }), "Clos Exemple Brut non-vintage"],
    ["a photo", async () => ({ photos: [{ mediaId: await server.world.addPhoto(server.ana.accountId), description: null }] }), "1 photo"],
  ])("says what a message without words holds: %s", async (_what, more, words) => {
    await friends();
    await write(server.world, server.ana, server.bo, "x", { text: null, ...await more() });
    await open();
    expect(rows()[0]).toContain(words);
  });

  it("says that a message was removed, that a chat has ended, and shows no name that is hidden", async () => {
    await friends();
    const { messageId } = await write(server.world, server.ana, server.bo, "Oops");
    await run(server.world, server.ana, { kind: "delete", messageId });
    await server.world.set(server.ana.accountId, { nameHidden: true });
    await open();
    expect(rows()[0]).toMatch(/^Name hidden.*This message was removed$/);
    await server.world.close(server.ana.accountId);
    await comeBack();
    expect(rows()[0]).toMatch(/^Former member.*This message was removedYou can’t write here now$/);
  });

  it("asks for no answer to a message that its writer took back", async () => {
    const { messageId } = await write(server.world, server.bo, server.ana, "Hello");
    await open();
    expect(rows()[0]).toContain("Waiting for an answer");
    await run(server.world, server.bo, { kind: "delete", messageId });
    await comeBack();
    expect(rows()[0]).toMatch(/This message was removed$/);
  });

  it("shows what the reader wrote in the direction of its own words, with who wrote it before that", async () => {
    await friends();
    await write(server.world, server.bo, server.ana, "\u05E9\u05DC\u05D5\u05DD?");
    await open();
    expect([...document.querySelectorAll("li bdi")].map((one) => one.textContent)).toEqual(["Ana", "\u05E9\u05DC\u05D5\u05DD?"]);
    expect(rows()[0]).toContain("You: \u05E9");
  });

  it("reads further down, says who came first there, and keeps no chat twice", async () => {
    await people(INBOX_PAGE + 2);
    await open();
    expect(rows()).toHaveLength(INBOX_PAGE);
    await press("Show earlier chats");
    expect(rows()).toHaveLength(INBOX_PAGE + 2);
    expect(focusedName()).toBe("Person 1");
    expect(new Set(rows()).size).toBe(INBOX_PAGE + 2);
    await comeBack();
    expect(rows()).toHaveLength(INBOX_PAGE + 2);
  });

  it("keeps a chat once that has moved from one page to the next in between", async () => {
    await people(INBOX_PAGE + 2);
    const reader = server.world.reader(server.bo.accountId);
    const first = await reader.read({ view: "chats" });
    if (!first.ok) throw new Error(first.refusal);
    const second = await reader.read({ view: "chats", after: first.value.next! });
    if (!second.ok) throw new Error(second.refusal);
    await open();
    server.nextRead = [Response.json({ ...second.value, rows: [first.value.rows.at(-1), ...second.value.rows] })];
    await press("Show earlier chats");
    expect(rows()).toHaveLength(INBOX_PAGE + 2);
  });

  it("does nothing for a tap right after the list has moved", async () => {
    await people(1);
    await open();
    const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
    await server.world.openChat(await server.world.join({ displayName: "Cai" }), server.bo);
    await comeBack();
    expect(rows()[0]).toMatch(/^Cai/);
    const heard = vi.fn((event: Event) => event.preventDefault());
    const tapFirst = async () => {
      const link = document.querySelector("li a")!;
      link.addEventListener("click", heard);
      await act(async () => { link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); });
    };
    await tapFirst();
    expect(heard).not.toHaveBeenCalled();
    now.mockReturnValue(11_000);
    await tapFirst();
    expect(heard).toHaveBeenCalledOnce();
  });

  it("asks who is signed in once an answer is for somebody else, and shows that person their own", async () => {
    await friends();
    await write(server.world, server.ana, server.bo, "Hello");
    const wait = await openWithClock();
    expect(rows()[0]).toMatch(/^Ana/);
    server.signedIn = server.ana.accountId;
    await wait(11_000);
    expect(rows()[0]).toMatch(/^Bo/);
  });

  it.each(["at the end of the list", "above the list"])("goes on when a later read takes the way to try again away, %s", async (where) => {
    await people(INBOX_PAGE + 2);
    const wait = await openWithClock();
    server.nextRead = [failure()];
    if (where === "above the list") {
      await act(async () => requestPilotVisibilityCheck());
      await wait(100);
      server.nextRead = [failure()];
      button("Try again").focus();
      await click(button("Try again"));
    } else await click(button("Show earlier chats"));
    await wait(100);
    expect(document.activeElement).toBe(button("Try again"));
    await wait(11_000);
    expect(alertText()).toBeNull();
    expect(document.activeElement).toBe(where === "above the list" ? document.querySelector("li") : button("Show earlier chats"));
  });

  it("stays at the end of the list when all of it is read again, which takes the way to try again away", async () => {
    await people(INBOX_PAGE + 2);
    await open();
    server.nextRead = [failure()];
    await press("Show earlier chats");
    expect(document.activeElement).toBe(button("Try again"));
    let arrive = () => {};
    const slow = new Promise<null>((done) => { arrive = () => done(null); });
    server.nextRead = [slow, slow];
    await comeBack();
    expect(button("Show earlier chats").disabled).toBe(true);
    const last = [...document.querySelectorAll("li")].at(-1);
    expect(document.activeElement).toBe(last);
    arrive();
    await settle();
    expect([rows().length, document.activeElement]).toEqual([INBOX_PAGE, last]);
  });

  it("goes on at the way to try again when the server refuses the list and all of it goes", async () => {
    await people(2);
    await open();
    document.querySelector<HTMLElement>("li a")!.focus();
    const slowDown = () => Response.json({ code: "SAFETY_SLOW_DOWN", message: "x" }, { status: INBOX_REFUSALS.SAFETY_SLOW_DOWN.status });
    server.nextRead = [slowDown(), slowDown()];
    await comeBack();
    expect([rows(), document.activeElement]).toEqual([[], button("Try again")]);
  });

  it("goes on at the first chat when the one with the focus goes, and moves nobody who has let go of it", async () => {
    await people(2);
    const cai = await server.world.join({ displayName: "Cai" });
    const gone = await server.world.openChat(cai, server.bo);
    await open();
    const leave = async (chatId: string) => { await run(server.world, server.bo, { kind: "leave", chatId }); await comeBack(); };
    document.querySelector<HTMLElement>("li a")!.focus();
    await leave(gone);
    expect([rows().length, focusedName()]).toEqual([2, "Person 1"]);
    const link = document.querySelector<HTMLElement>("li a")!;
    link.focus();
    link.blur();
    await leave(link.getAttribute("href")!.split("=")[1]);
    expect([rows().length, document.activeElement]).toEqual([1, document.body]);
    const last = document.querySelector<HTMLElement>("li a")!;
    last.focus();
    await leave(last.getAttribute("href")!.split("=")[1]);
    expect([rows().length, document.activeElement?.getAttribute("role")]).toEqual([0, "status"]);
  });

  it("opens the notices from their tab, and shows no chat there while they are not read yet", async () => {
    await people(1);
    const turnTo = await openWithTabs();
    expect(rows()).toHaveLength(1);
    let arrive = () => {};
    server.nextRead = [new Promise((done) => { arrive = () => done(null); })];
    await turnTo("Notices");
    expect([rows(), tab("Notices").getAttribute("aria-current"), document.querySelector("section")?.getAttribute("aria-label")]).toEqual([[], "page", "Notices"]);
    arrive();
    await settle();
    await turnTo("Chats");
    expect(rows()[0]).toMatch(/^Person 0/);
  });

  it("says at the end of the list when what comes after it can't be read, with the way to try again there", async () => {
    await people(INBOX_PAGE + 2);
    await open();
    server.nextRead = [failure()];
    await press("Show earlier chats");
    expect(document.querySelector("ul")!.compareDocumentPosition(document.querySelector('[role="alert"]')!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(document.activeElement).toBe(button("Try again"));
    await press("Try again");
    expect(rows()).toHaveLength(INBOX_PAGE + 2);
    expect(focusedName()).toBe("Person 1");
  });

  it("keeps saying at the end of the list why no more came while the connection is down", async () => {
    await people(INBOX_PAGE + 2);
    const wait = await openWithClock();
    server.nextRead = Array.from({ length: 5 }, failure);
    await click(button("Show earlier chats"));
    await wait(11_000);
    expect(server.nextRead.length).toBeLessThan(4);
    expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(document.querySelector("ul")!.compareDocumentPosition(document.querySelector('[role="alert"]')!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("keeps the list when it can't be read again, says so, and tries again", async () => {
    await friends();
    await write(server.world, server.ana, server.bo, "Still here");
    await open();
    server.nextRead = [failure(), failure()];
    await comeBack();
    expect(alertText()).toMatch(/couldn’t load this.*may be old/);
    expect(rows()[0]).toContain("Still here");
    server.nextRead = [failure()];
    await press("Try again");
    expect(document.activeElement).toBe(button("Try again"));
    await press("Try again");
    expect(alertText()).toBeNull();
    expect(document.activeElement).toBe(document.querySelector("li"));
  });

  it("asks for new messages by itself, slower when nobody touches the page, and not in a hidden tab", async () => {
    await friends();
    const wait = await openWithClock();
    await write(server.world, server.ana, server.bo, "Are you there?");
    expect(rows()).toEqual([]);
    await wait(10_000);
    expect(rows()[0]).toContain("Are you there?");
    expect(tab("Chats").textContent).toBe("Chats1 with new messages");
    await wait(150_000);
    const before = server.reads.length;
    await wait(50_000);
    expect(server.reads.length - before).toBeLessThanOrEqual(2);
    await write(server.world, server.ana, server.bo, "Still there?");
    await wait(61_000);
    expect(rows()[0]).toContain("Still there?");
    // Whoever touches the page again is back.
    const rested = server.reads.length;
    await act(async () => { window.dispatchEvent(new Event("pointerdown")); });
    await wait(100);
    expect(server.reads.length).toBeGreaterThan(rested);
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    const hidden = server.reads.length;
    await wait(600_000);
    expect(server.reads).toHaveLength(hidden);
  });

  it("asks nothing any more after the page was left, also when an answer was on its way then", async () => {
    const wait = await openWithClock();
    let arrive = () => {};
    server.nextRead = [0, 1].map(() => new Promise((done) => { arrive = ((before) => () => { before(); done(null); })(arrive); }));
    await wait(10_500);
    await cleanup();
    const left = server.reads.length;
    arrive();
    await wait(120_000);
    expect(server.reads).toHaveLength(left);
  });
});
