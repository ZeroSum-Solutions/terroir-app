import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { INBOX_PAGE, INBOX_REFUSALS } from "@/domains/pilot/inbox/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { alertText, button, escapeForSure, pressInSheet, pretendInbox, run, sendReportSlowly, settle, statusText, write, type PretendInbox } from "./inbox-test-helpers";
import { MyInbox } from "./my-inbox";

const route = vi.hoisted(() => ({ query: "", push: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(route.query), useRouter: () => ({ push: route.push }) }));

let server: PretendInbox;
beforeEach(async () => {
  route.query = "";
  route.push.mockClear();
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

async function open(view: "chats" | "requests" = "chats") {
  route.query = view === "requests" ? "view=requests" : "";
  const page = await mount(<MyInbox />);
  await settle();
  return page;
}
/** Whose row has the focus. A day may follow the name without a space, in some languages with a number first. */
const focusedName = () => document.activeElement?.querySelector("bdi")?.textContent;
/** How the chat stands for Ana. */
async function atAna() {
  const rowsOf = async (view: "chats" | "requests") => { const answer = await server.world.reader(server.ana.accountId).read({ view }); return answer.ok ? answer.value.rows : []; };
  return [...await rowsOf("chats"), ...await rowsOf("requests")].map(({ state }) => state);
}
const press = async (name: string) => { await click(button(name)); await settle(); };
const rows = () => [...document.querySelectorAll("li")].map((row) => row.textContent ?? "");
const tab = (label: string) => [...document.querySelectorAll("nav a")].find((one) => one.textContent?.startsWith(label))!;
const page = () => document.body.textContent ?? "";
const comeBack = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
const failure = () => new Response("<html>", { status: 502 });
/** Ana and Bo follow each other, so what they write is no request. */
const friends = async () => { await server.world.follow(server.ana, server.bo); await server.world.follow(server.bo, server.ana); };

/** The clock of the page, once it is there. */
async function openWithClock(view: "chats" | "requests" = "chats") {
  route.query = view === "requests" ? "view=requests" : "";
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
    ["a wine", async () => ({ wine: await server.world.addWine({ producer: "Clos Exemple", name: "Les Terrasses", vintage: 2019 }) }), "Clos Exemple, Les Terrasses, 2019"],
    ["a wine without a year", async () => ({ wine: await server.world.addWine({ producer: "Clos Exemple", name: "Brut", vintage: "non_vintage" as const }) }), "Clos Exemple, Brut, non-vintage"],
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
    const leave = async (chatId: string) => { await run(server.world, server.bo, { kind: "leave", chatId, onlyRequest: false }); await comeBack(); };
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
    expect([rows().length, document.activeElement?.textContent]).toEqual([0, expect.stringMatching(/^No chats yet/)]);
  });

  it("opens the requests from their tab, and shows no chat there while they are not read yet", async () => {
    await people(1);
    const turnTo = await openWithTabs();
    expect(rows()).toHaveLength(1);
    let arrive = () => {};
    server.nextRead = [new Promise((done) => { arrive = () => done(null); })];
    await turnTo("Requests");
    expect([rows(), tab("Requests").getAttribute("aria-current"), document.querySelector("section")?.getAttribute("aria-label")]).toEqual([[], "page", "Requests"]);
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

describe("requests", () => {
  beforeEach(async () => { await write(server.world, server.ana, server.bo, "May I ask you\nsomething?"); });

  it("keeps a request out of the chats, and counts it", async () => {
    expect((await open()).textContent).toContain("No chats yet");
    expect(tab("Requests").textContent).toBe("Requests1 waiting for you");
  });

  it("shows the whole message with its wine, who wrote it, and leads to them", async () => {
    const cai = await server.world.join({ handle: "cai_test", displayName: "Cai" });
    const wine = await server.world.addWine();
    await write(server.world, cai, server.bo, "This one", { wine });
    const page = await open("requests");
    expect(rows()[0]).toMatch(/^Cai @cai_test.*This one.*Les Terrasses, 2019/);
    expect(rows()[1]).toContain("May I ask you\nsomething?");
    expect([...page.querySelectorAll("li:first-child a")].map((link) => link.getAttribute("href")))
      .toEqual([`/pilot/people?id=${cai.memberId}`, `/pilot/wines?id=${wine.wineId}&edition=${wine.editionId}`]);
  });

  it("goes to the chat after a yes, and asks nothing more until it is there", async () => {
    await open("requests");
    await press("Say yes to Ana");
    expect([button("Say yes").disabled, button("Say no").disabled]).toEqual([true, true]);
    const { command } = server.sent[0];
    expect(command).toEqual({ kind: "accept", chatId: expect.any(String) });
    expect(route.push).toHaveBeenCalledWith(`/pilot/inbox/chat?id=${"chatId" in command ? command.chatId : ""}`);
  });

  it("asks before a no, and takes the request away after it", async () => {
    await open("requests");
    await press("Say no to Ana");
    expect(server.sent).toEqual([]);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Say no to Ana?");
    await press("Not now");
    expect(document.activeElement).toBe(button("Say no to Ana"));
    await press("Say no to Ana");
    await press("Say no");
    expect(server.sent.map(({ command }) => command.kind)).toEqual(["leave"]);
    expect(rows()).toEqual([]);
    expect(document.activeElement?.textContent).toBe("That request is gone. We didn’t tell them.");
    expect(tab("Requests").textContent).toBe("Requests");
  });

  it("keeps the request and says what is unknown when the answer is lost, and the same press settles it", async () => {
    await open("requests");
    server.next = ["lost"];
    await press("Say yes to Ana");
    expect(alertText()).toMatch(/don’t know if this was saved/);
    expect(route.push).not.toHaveBeenCalled();
    await press("Say yes to Ana");
    expect(route.push).toHaveBeenCalledTimes(1);
  });

  it("goes on after a yes whose answer was lost when the chat itself shows that it was saved", async () => {
    await open("requests");
    server.next = ["saved but lost"];
    await press("Say yes to Ana");
    expect(alertText()).toBeNull();
    expect(route.push).toHaveBeenCalledTimes(1);
  });

  it("says what became of a yes without an answer when the request is gone from the list by itself", async () => {
    const wait = await openWithClock("requests");
    server.next = ["saved but lost"];
    server.nextRead = [failure()];
    button("Say yes to Ana").focus();
    await click(button("Say yes to Ana"));
    await wait(100);
    expect(alertText()).toMatch(/don’t know if this was saved/);
    await wait(11_000);
    expect([rows(), alertText()]).toEqual([[], null]);
    expect(statusText()).toBe("That request isn’t waiting any more. If your yes was saved, the chat is with your chats.");
    expect(document.activeElement?.getAttribute("role")).toBe("status");
  });

  it.each(["before", "after"])("speaks of that yes and not of a no to somebody else that came %s it", async (when) => {
    await write(server.world, await server.world.join({ displayName: "Cai" }), server.bo, "Me too");
    const wait = await openWithClock("requests");
    const no = async () => { for (const name of ["Say no to Cai", "Say no"]) { await click(button(name)); await wait(100); } };
    if (when === "before") await no();
    server.next = ["saved but lost"];
    server.nextRead = [failure()];
    await click(button("Say yes to Ana"));
    await wait(100);
    if (when === "after") await no();
    expect(statusText()).toBe("That request is gone. We didn’t tell them.");
    (document.activeElement as HTMLElement).blur();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    await wait(11_000);
    expect(rows()).toEqual([]);
    expect(statusText()).toBe("That request isn’t waiting any more. If your yes was saved, the chat is with your chats.");
    // Somebody further down is not taken to the top.
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
  });

  it("speaks of the last answer when neither the yes nor the no after it got one", async () => {
    const wait = await openWithClock("requests");
    server.next = ["lost", "saved but lost"];
    for (const name of ["Say yes to Ana", "Say no to Ana", "Say no"]) { await click(button(name)); await wait(100); }
    expect(alertText()).toMatch(/don’t know if this was saved/);
    // Somebody who has gone on with something else is left there.
    (tab("Chats") as HTMLElement).focus();
    await wait(11_000);
    expect([rows(), statusText()]).toEqual([[], "That request isn’t waiting any more."]);
    expect(document.activeElement).toBe(tab("Chats"));
  });

  it.each(["a no", "a yes to somebody who has gone"])("keeps a report open that was started while %s was on its way", async (what) => {
    const wait = await openWithClock("requests");
    let arrive = () => {};
    server.next = [new Promise((done) => { arrive = () => done(null); })];
    for (const name of what === "a no" ? ["Say no to Ana", "Say no"] : ["Say yes to Ana"]) { await click(button(name)); await wait(100); }
    if (what !== "a no") await server.world.block(server.ana, server.bo);
    await click(button("Report"));
    await wait(100);
    arrive();
    await wait(11_000);
    expect([document.querySelectorAll("dialog[open]").length, rows().length]).toEqual([1, 1]);
    expect(statusText()).toBe(what === "a no" ? "That request is gone. We didn’t tell them." : "That request isn’t there any more.");
    if (what === "a no") expect(button("Saying no…").disabled).toBe(true);
    // The row goes with the sheet, and not only with the next read.
    await click([...document.querySelectorAll<HTMLElement>("dialog[open] button")].find((one) => one.textContent === "Not now")!);
    await wait(100);
    expect([rows(), document.activeElement?.getAttribute("role")]).toEqual([[], "status"]);
  });

  it("leaves the focus where somebody went on while their no was on its way", async () => {
    await write(server.world, await server.world.join({ displayName: "Cai" }), server.bo, "Me too");
    await open("requests");
    let arrive = () => {};
    server.next = [new Promise((done) => { arrive = () => done(null); })];
    await press("Say no to Cai");
    await press("Say no");
    button("Say yes to Ana").focus();
    arrive();
    await settle();
    expect([rows().length, statusText()]).toEqual([1, "That request is gone. We didn’t tell them."]);
    expect(document.activeElement).toBe(button("Say yes to Ana"));
  });

  it("keeps a report open that is being sent when a no is answered, also after a few presses of Escape", async () => {
    await open("requests");
    let arrive = () => {};
    server.next = [new Promise((done) => { arrive = () => done(null); })];
    await press("Say no to Ana");
    await press("Say no");
    await press("Report");
    const answerReport = await sendReportSlowly();
    arrive();
    await settle();
    await escapeForSure();
    expect([rows().length, document.querySelector("dialog[open]")?.textContent?.includes("Sending…")]).toEqual([1, true]);
    await answerReport();
    await pressInSheet("Close");
    expect([rows(), statusText()]).toEqual([[], "That request is gone. We didn’t tell them."]);
  });

  it.each(["on another device", "here, without an answer"])("ends no chat with a no when the yes was already given: %s", async (where) => {
    await open("requests");
    if (where.startsWith("here")) {
      server.next = ["saved but lost"];
      server.nextRead = [failure()];
      await press("Say yes to Ana");
    } else {
      const answer = await server.world.reader(server.bo.accountId).read({ view: "requests" });
      if (answer.ok) await run(server.world, server.bo, { kind: "accept", chatId: answer.value.rows[0].chatId });
    }
    await press("Say no to Ana");
    await press("Say no");
    expect(await atAna()).toEqual(["open"]);
    expect(rows()).toEqual([]);
    expect(statusText()).toBe("You answered this already, so nothing was changed. It is with your chats.");
  });

  it("says no to the newer request too when the one on the page was taken back meanwhile", async () => {
    await open("requests");
    const first = await server.world.reader(server.bo.accountId).read({ view: "requests" });
    if (!first.ok) throw new Error(first.refusal);
    await run(server.world, server.ana, { kind: "leave", chatId: first.value.rows[0].chatId, onlyRequest: false });
    await write(server.world, server.ana, server.bo, "Hello again");
    await press("Say no to Ana");
    await press("Say no");
    expect(server.sent.map(({ command }) => command)).toEqual([{ kind: "leave", chatId: first.value.rows[0].chatId, onlyRequest: true }]);
    expect(await server.world.reader(server.bo.accountId).read({ view: "requests" })).toMatchObject({ ok: true, value: { rows: [] } });
    expect([rows(), statusText()]).toEqual([[], "That request is gone. We didn’t tell them."]);
  });

  it("shows where to agree to the member terms when a yes needs that", async () => {
    await server.world.set(server.bo.accountId, { consent: "outdated" });
    await open("requests");
    await press("Say yes to Ana");
    expect(alertText()).toBe("Agree to the member terms first. Nothing was saved.");
    expect(document.querySelector('a[href="/pilot/people/me"]')?.textContent).toBe("See the member terms");
  });

  it.each(["another request", "the same request"])("takes nobody away from a report on %s when a yes is answered", async (which) => {
    await write(server.world, await server.world.join({ displayName: "Cai" }), server.bo, "Me too");
    await open("requests");
    const card = (name: string) => [...document.querySelectorAll("li")].find((row) => row.textContent?.startsWith(name))!;
    let arrive = () => {};
    server.next = [new Promise((done) => { arrive = () => done(null); })];
    await press("Say yes to Ana");
    await click([...card(which.startsWith("another") ? "Cai" : "Ana").querySelectorAll("button")].find((one) => one.textContent === "Report")!);
    await settle();
    arrive();
    await settle();
    expect(document.querySelectorAll("dialog[open]")).toHaveLength(1);
    expect(route.push).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(which.startsWith("another") ? 1 : 2);
    expect(statusText()).toBe("You said yes. The chat is with your chats now.");
  });

  it("takes away a request that is gone", async () => {
    await open("requests");
    await server.world.block(server.ana, server.bo);
    await press("Say yes to Ana");
    expect(rows()).toEqual([]);
    expect(statusText()).toBe("That request isn’t there any more.");
    expect(route.push).not.toHaveBeenCalled();
  });

  it("keeps a request that is gone for as long as a sheet is open on it", async () => {
    await open("requests");
    await server.world.close(server.ana.accountId);
    const sheet = document.createElement("dialog");
    sheet.setAttribute("open", "");
    document.querySelector("li")!.append(sheet);
    await comeBack();
    expect(rows()).toHaveLength(1);
    sheet.remove();
    await comeBack();
    expect(rows()).toEqual([]);
  });

  it.each(["opened before the read", "opened while the read was on its way"])("keeps a report that somebody writes when its request goes, %s", async (when) => {
    const wait = await openWithClock("requests");
    const report = async () => { await click(button("Report")); await wait(500); };
    let arrive = () => {};
    if (when.endsWith("way")) server.nextRead = [0, 1].map(() => new Promise((done) => { arrive = ((before) => () => { before(); done(null); })(arrive); }));
    else await report();
    await wait(10_000);
    if (when.endsWith("way")) await report();
    await server.world.close(server.ana.accountId);
    arrive();
    await wait(25_000);
    expect([rows().length, document.querySelectorAll("dialog[open]").length]).toEqual([1, 1]);
    await act(async () => [...document.querySelectorAll<HTMLElement>("dialog[open] button")].find((one) => one.textContent === "Not now")!.click());
    await wait(11_000);
    expect(rows()).toEqual([]);
  });

  it("brings no answered request back from a read that was on its way", async () => {
    const wait = await openWithClock("requests");
    const old = await server.world.reader(server.bo.accountId).read({ view: "requests" });
    if (!old.ok) throw new Error(old.refusal);
    let arrive = () => {};
    const late = new Promise<Response>((done) => { arrive = () => done(Response.json(old.value)); });
    server.nextRead = [late.then((answer) => answer.clone()), late.then((answer) => answer.clone())];
    await wait(10_000);
    await click(button("Say no to Ana"));
    await wait(500);
    await click(button("Say no"));
    await wait(100);
    expect(rows()).toEqual([]);
    arrive();
    await wait(100);
    expect(rows()).toEqual([]);
  });

  it("says that a request has gone by itself to somebody who was about to answer it", async () => {
    await write(server.world, await server.world.join({ displayName: "Cai" }), server.bo, "Me too");
    await open("requests");
    const asked = [...document.querySelectorAll("li")].find((row) => row.textContent?.startsWith("Ana"))!;
    await click([...asked.querySelectorAll("button")].find((one) => one.textContent === "Say no")!);
    await settle();
    expect(asked.contains(document.activeElement)).toBe(true);
    await server.world.block(server.ana, server.bo);
    await comeBack();
    expect(rows()).toHaveLength(1);
    expect(document.activeElement?.getAttribute("role")).toBe("status");
    expect(document.activeElement?.textContent).toBe("That request isn’t waiting any more.");
  });

  it("stays at a request when only the name in it goes", async () => {
    await write(server.world, await server.world.join({ displayName: "Cai" }), server.bo, "Me too");
    await open("requests");
    const asked = [...document.querySelectorAll("li")].find((row) => row.textContent?.startsWith("Ana"))!;
    asked.querySelector("a")!.focus();
    await server.world.set(server.ana.accountId, { nameHidden: true });
    await comeBack();
    expect([rows().length, asked.querySelector("a")]).toEqual([2, null]);
    expect(document.activeElement).toBe(asked);
  });

  it.each(["is about to say no", "has said yes and got no answer"])("says of a request that has moved to the next page only that it isn't on this one: the reader %s", async (what) => {
    for (let n = 1; n < INBOX_PAGE; n += 1) await write(server.world, await server.world.join({ displayName: `Person ${n}` }), server.bo, "Hello");
    await open("requests");
    if (what.startsWith("has")) [server.next, server.nextRead] = [["lost"], [failure()]];
    await press(`${what.startsWith("has") ? "Say yes" : "Say no"} to Ana`);
    const newest = await server.world.join({ displayName: "Cai" });
    await write(server.world, newest, server.bo, "Me too");
    await comeBack();
    expect(rows().join()).not.toContain("Ana");
    expect(statusText()).toMatch(what.startsWith("has") ? /^That request isn’t on this page any more. If your yes was saved/ : /^That request isn’t on this page any more.$/);
    expect(document.activeElement?.getAttribute("role")).toBe("status");
    // The one that took its place goes, and it is back.
    const cai = [...document.querySelectorAll("li")].find((row) => row.textContent?.startsWith("Cai"))!;
    if (what.startsWith("is")) {
      await click([...cai.querySelectorAll("button")].find((one) => one.textContent === "Say no")!);
      await server.world.set(newest.accountId, { consent: "withdrawn" });
      await comeBack();
      // Older ones are still here, so this one is over.
      expect(document.activeElement?.textContent).toBe("That request isn’t waiting any more.");
      expect(rows().at(-1)).toMatch(/^Ana/);
      await server.world.set(newest.accountId, { consent: "given" });
      await comeBack();
      expect([rows()[0].startsWith("Cai"), statusText()]).toEqual([true, ""]);
    }
    await press("Show earlier requests");
    expect([rows().at(-1)?.startsWith("Ana"), statusText()]).toEqual([true, ""]);
  });

  it("says nothing of a request that is gone only for as long as the list is refused", async () => {
    const wait = await openWithClock("requests");
    await click(button("Say no to Ana"));
    server.nextRead = [Response.json({ code: "SAFETY_SLOW_DOWN", message: "x" }, { status: INBOX_REFUSALS.SAFETY_SLOW_DOWN.status })];
    await wait(11_000);
    expect(rows()).toEqual([]);
    expect(document.activeElement).toBe(button("Try again"));
    await wait(11_000);
    expect([rows().length, page()]).toEqual([1, expect.not.stringContaining("any more")]);
  });

  it("goes on to the requests behind the first page once all of that are answered", async () => {
    for (let n = 0; n < INBOX_PAGE; n += 1) await write(server.world, await server.world.join({ displayName: `Person ${n}` }), server.bo, "Hello");
    await open("requests");
    expect(rows()).toHaveLength(INBOX_PAGE);
    for (let n = INBOX_PAGE - 1; n >= 0; n -= 1) {
      await click(button("Say no to"));
      await press("Say no");
    }
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatch(/^Ana/);
  });

  it("doesn't say that there is nothing newer while it reads the page behind the last one, or can't", async () => {
    const waiting = await server.world.reader(server.bo.accountId).read({ view: "requests" });
    server.nextRead = [Response.json(waiting.ok ? { ...waiting.value, next: "more" } : null)];
    await open("requests");
    expect(rows()).toHaveLength(1);
    let arrive = () => {};
    server.nextRead = [0, 1].map(() => new Promise((done) => { arrive = ((before) => () => { before(); done(failure()); })(arrive); }));
    await click(button("Say no to Ana"));
    await press("Say no");
    expect([rows(), button("Show earlier requests").disabled, page()]).toEqual([[], true, expect.not.stringContaining("Nothing newer")]);
    arrive();
    await settle();
    expect(alertText()).toMatch(/couldn’t load this/);
    expect(page()).not.toContain("Nothing newer");
  });

  it("shows no chat with a yes and a no while the requests are not read yet", async () => {
    await friends();
    await write(server.world, server.bo, await server.world.join({ displayName: "Cai" }), "Hello");
    const requests = await server.world.reader(server.bo.accountId).read({ view: "requests" });
    const turnTo = await openWithTabs();
    expect(rows()).toHaveLength(1);
    let arrive = () => {};
    server.nextRead = [new Promise((done) => { arrive = () => done(Response.json(requests.ok ? requests.value : null)); })];
    await turnTo("Requests");
    expect(rows()).toEqual([]);
    arrive();
    await settle();
    expect(rows()[0]).toMatch(/^Ana/);
  });

  it("takes nobody to a chat who went somewhere else before the answer", async () => {
    await open("requests");
    let arrive = () => {};
    server.next = [new Promise((done) => { arrive = () => done(null); })];
    await press("Say yes to Ana");
    await cleanup();
    arrive();
    await settle();
    expect(server.sent).toHaveLength(1);
    expect(route.push).not.toHaveBeenCalled();
  });

  it("reports the message itself, and takes the request away with a block of its writer", async () => {
    await open("requests");
    const answer = await server.world.reader(server.bo.accountId).read({ view: "requests" });
    await press("Report");
    await click(document.querySelector("dialog[open] input[type=radio]")!);
    await pressInSheet("Send report");
    expect(server.safety).toMatchObject([{ kind: "report", item: { kind: "message", id: answer.ok && answer.value.rows[0].last?.messageId } }]);
    await pressInSheet("Close");
    await press("Block or mute");
    await pressInSheet("Block");
    await server.world.block(server.bo, server.ana);
    expect(rows()).toHaveLength(1);
    await pressInSheet("Close");
    expect(server.safety.at(-1)).toEqual({ kind: "block", memberId: server.ana.memberId });
    expect(rows()).toEqual([]);
    expect(document.activeElement?.textContent).toBe("They are blocked, and their message is out of your inbox.");
    expect(tab("Requests").textContent).toBe("Requests");
  });

  it("takes the request of somebody muted away at once, and reads all of it again when a mute may have been saved", async () => {
    await open("requests");
    await press("Block or mute");
    const answers = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === "/api/pilot/safety") throw new TypeError("Failed to fetch");
      return answers(url, init);
    });
    await pressInSheet("Mute instead");
    const before = server.reads.length;
    await pressInSheet("Not now");
    // It wasn't saved, so the request is still there.
    expect(server.reads.slice(before).sort()).toEqual(["counts", "requests"]);
    expect(rows()).toHaveLength(1);
    vi.mocked(fetch).mockImplementation(answers);
    await press("Block or mute");
    await pressInSheet("Mute instead");
    await server.world.mute(server.bo, server.ana);
    expect(rows()).toHaveLength(1);
    await pressInSheet("Close");
    expect(server.safety.at(-1)).toEqual({ kind: "mute", memberId: server.ana.memberId });
    expect(rows()).toEqual([]);
    expect(document.activeElement?.textContent).toBe("They are muted, and their request is out of your list.");
    expect(tab("Requests").textContent).toBe("Requests");
  });

  it("takes the request away when a mute without an answer was saved after all", async () => {
    await open("requests");
    await press("Block or mute");
    const answers = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url !== "/api/pilot/safety") return answers(url, init);
      await server.world.mute(server.bo, server.ana);
      throw new TypeError("Failed to fetch");
    });
    await pressInSheet("Mute instead");
    await pressInSheet("Not now");
    expect([rows(), tab("Requests").textContent]).toEqual([[], "Requests"]);
    expect(document.body.textContent).toContain("That request isn’t waiting any more.");
  });

  it("does nothing for a press right after the list has moved", async () => {
    await open("requests");
    vi.spyOn(performance, "now").mockReturnValue(10_000);
    await write(server.world, await server.world.join({ displayName: "Cai" }), server.bo, "Me too");
    await comeBack();
    await act(async () => { button("Say yes").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); });
    expect(server.sent).toEqual([]);
  });
});
