import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { INBOX_PAGE } from "@/domains/pilot/inbox/port";
import { MEMBER_ORIGIN } from "@/domains/pilot/wines/port";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { giveWine, keepOutbox, openOutbox } from "./chat/outbox";
import { alertText, button, pretendInbox, run, settle, write, type PretendInbox } from "./inbox-test-helpers";
import { chatHref } from "./inbox-words";
import { WinePanel } from "./wine-panel";

const went = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => went }));

const origin = { ...MEMBER_ORIGIN, confidence: "low" as const };
const wineId = crypto.randomUUID(), [young, old] = [crypto.randomUUID(), crypto.randomUUID()];
const words = { producer: "Clos Exemple", name: "Les Terrasses" };
/** `next` answers one read of the wine another way. */
const wines = { next: [] as Promise<Response | null>[] };

let server: PretendInbox;
beforeEach(async () => {
  server = await pretendInbox();
  went.push.mockClear();
  wines.next = [];
  // A browser gives the focus back to what had it when the sheet opened. The pretend one of the tests doesn't.
  const { showModal, close } = HTMLDialogElement.prototype, had = new WeakMap<HTMLDialogElement, HTMLElement>();
  vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) { had.set(this, document.activeElement as HTMLElement); showModal.call(this); });
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) { close.call(this); had.get(this)?.focus(); });
  const others = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (!String(url).startsWith("/api/pilot/wines?")) return others(url, init);
    const asked = new URL(String(url), "http://test").searchParams;
    return await wines.next.shift() ?? Response.json({ version: 1, accountId: server.signedIn, view: "wine", body: {
      wineId, editionId: asked.get("edition"), ...words, origin, checked: false, factsVersion: "a".repeat(64), facts: [],
      vintages: [{ editionId: old, vintage: 2018, origin }, { editionId: young, vintage: 2019, origin }],
    } });
  });
});
afterEach(async () => {
  await cleanup();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const Panel = (more: Partial<Parameters<typeof WinePanel>[0]>) => <WinePanel wineId={wineId} editionId={young} accountId={server.bo.accountId} {...more} />;
async function open(more: Partial<Parameters<typeof WinePanel>[0]> = {}) {
  const page = await mount(Panel(more));
  await settle();
  await press("Send in a message");
  return page;
}
const press = async (name: string) => { await click(button(name)); await settle(); };
/** A press as a finger gives it. */
const tap = async (name: string) => {
  await act(async () => { button(name).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); });
  await settle();
};
const sheet = () => document.querySelector("dialog[open]");
const focused = () => document.activeElement?.textContent;
const chats = () => [...document.querySelectorAll("[data-row]")].map((row) => row.textContent);
const kept = (chatId: string) => openOutbox(server.bo.accountId, `id=${chatId}`);

describe("sending a wine from its page", () => {
  it("takes it to the chat that was chosen, beside what is written there, and sends nothing", async () => {
    const chatId = await server.world.openChat(server.ana, server.bo);
    const own = { wineId: crypto.randomUUID(), editionId: null, words: "Clos Exemple, Red" };
    keepOutbox(server.bo.accountId, `id=${chatId}`, { draft: "Try this", wine: own, entries: [] });
    await open();
    expect(focused()).toBe("Choose a chat");
    expect(sheet()?.textContent).toContain("Clos Exemple, Les Terrasses, 2019 goes to the chat you choose, beside what you write there.");
    expect(sheet()?.textContent).toContain("1 chat.");
    expect(chats()).toEqual(["Ana@ana_test"]);
    await press("Ana");
    expect(went.push.mock.calls).toEqual([[`/pilot/inbox/chat?id=${chatId}`]]);
    expect(kept(chatId)).toEqual({ draft: "Try this\nClos Exemple, Red", wine: { wineId, editionId: young, words: "Clos Exemple, Les Terrasses, 2019" }, entries: [] });
    expect(server.sent).toEqual([]);
  });

  it("goes without a vintage where the page shows none, and with the one that is chosen on the page meanwhile", async () => {
    const chatId = await server.world.openChat(server.ana, server.bo);
    const Page = () => {
      const [editionId, setEditionId] = useState<string | null>(null);
      return <><button onClick={() => setEditionId(old)}>2018</button>{Panel({ editionId })}</>;
    };
    await mount(<Page />);
    await press("Send in a message");
    await press("Ana");
    expect(kept(chatId).wine).toEqual({ wineId, editionId: null, words: "Clos Exemple, Les Terrasses" });
    let arrive = () => {};
    wines.next = [new Promise((done) => { arrive = () => done(null); })];
    await press("2018");
    await press("Send in a message");
    expect([chats(), sheet()?.textContent?.includes("This wine goes to the chat you choose"), sheet()?.textContent?.includes("Loading…")]).toEqual([[], true, true]);
    arrive();
    await settle();
    await press("Ana");
    expect(kept(chatId).wine).toEqual({ wineId, editionId: old, words: "Clos Exemple, Les Terrasses, 2018" });
  });

  it("goes to the room of a club too, once somebody wrote in it", async () => {
    const { world, ana, bo } = server, clubId = await world.startClub(ana, "Tuesday Tasters");
    await world.enterClub(clubId, bo);
    const answer = await world.reader(ana.accountId).read({ view: "room", clubId });
    if (!answer.ok) throw new Error(answer.refusal);
    const { chatId } = answer.value.room;
    await run(world, ana, { kind: "send", to: { kind: "room", chatId, from: ana.memberId }, text: "Welcome", wine: null, photos: [] });
    await open();
    expect(chats()).toEqual(["Tuesday TastersClub"]);
    await press("Tuesday Tasters");
    expect(went.push.mock.calls).toEqual([[chatHref(chatId)]]);
    expect(kept(chatId).wine).toMatchObject({ wineId, editionId: young });
  });

  it("goes to a producer too, also before anybody has answered there", async () => {
    const { world, ana, bo } = server, pageId = await world.addPage("Bodega Uno");
    await world.joinTeam(pageId, ana);
    const { chatId } = await run(world, bo, { kind: "send", to: { kind: "page", pageId, from: bo.memberId }, text: "Hello", wine: null, photos: [] });
    await open();
    expect(chats()).toEqual(["Bodega UnoProducer"]);
    await press("Bodega Uno");
    expect(went.push.mock.calls).toEqual([[chatHref(chatId)]]);
    await cleanup();
    await world.leaveTeam(pageId, ana);
    await open();
    expect(chats()).toEqual([]);
  });

  it("offers only chats that one can write in, and says how to write to somebody new", async () => {
    await write(server.world, server.bo, server.ana, "Hello");
    await open();
    expect(chats()).toEqual([]);
    expect(document.body.textContent).toContain("You have no chat that you can write in yet.To write to somebody new, open their page and press “Write a message”.");
    await cleanup();
    const { chatId } = await run(server.world, server.ana, { kind: "accept", chatId: (await server.world.reader(server.ana.accountId).read({ view: "requests" }) as { value: { rows: { chatId: string }[] } }).value.rows[0].chatId });
    await open();
    expect(chats()).toEqual(["Ana@ana_test"]);
    await run(server.world, server.ana, { kind: "leave", chatId, onlyRequest: false });
    await cleanup();
    await open();
    expect(chats()).toEqual([]);
  });

  it("goes on at the first of the next chats", async () => {
    for (let n = 0; n <= INBOX_PAGE; n += 1) await server.world.openChat(await server.world.join({ handle: `friend_${n}`, displayName: `Friend ${n}` }), server.bo);
    await open();
    expect(chats()).toHaveLength(INBOX_PAGE);
    button("Show more chats").focus();
    await press("Show more chats");
    expect(chats()).toHaveLength(INBOX_PAGE + 1);
    expect(focused()).toBe("Friend 0@friend_0");
  });

  it("goes on at the way to try again when the next chats don't come, and then at the first of them", async () => {
    for (let n = 0; n <= INBOX_PAGE; n += 1) await server.world.openChat(await server.world.join({ handle: `friend_${n}`, displayName: `Friend ${n}` }), server.bo);
    await open();
    server.nextRead = [new Response("<html>", { status: 502 })];
    button("Show more chats").focus();
    await press("Show more chats");
    expect([focused(), chats().length]).toEqual(["Try again", INBOX_PAGE]);
    await press("Try again");
    expect([focused(), alertText()]).toEqual(["Friend 0@friend_0", null]);
  });

  it("goes on at how it stands when the next chats can't be written in", async () => {
    const quiet = await server.world.join({ handle: "quiet_one", displayName: "Quiet" });
    const chatId = await server.world.openChat(quiet, server.bo);
    await run(server.world, quiet, { kind: "leave", chatId, onlyRequest: false });
    for (let n = 0; n < INBOX_PAGE; n += 1) await server.world.openChat(await server.world.join({ handle: `friend_${n}`, displayName: `Friend ${n}` }), server.bo);
    await open();
    expect(sheet()?.textContent).toContain(`${INBOX_PAGE} chats, and there are more.`);
    button("Show more chats").focus();
    await press("Show more chats");
    expect([chats().length, focused()]).toEqual([INBOX_PAGE, `${INBOX_PAGE} chats.`]);
  });

  it("stays on the page when something typed there asks for it", async () => {
    const chatId = await server.world.openChat(server.ana, server.bo);
    await open();
    // What the page remembers as the place to come back to must still be there.
    let at: string | null | undefined;
    const stay = (event: Event) => { at = focused(); event.preventDefault(); };
    window.addEventListener("terroir:workspace-navigation", stay);
    button("Ana").focus();
    await press("Ana");
    window.removeEventListener("terroir:workspace-navigation", stay);
    // The page says why, so the sheet doesn't stand over it.
    expect([went.push.mock.calls, kept(chatId), sheet()]).toEqual([[], { draft: "", entries: [] }, null]);
    expect([at, focused()]).toEqual(["Send in a message", "Send in a message"]);
  });

  it.each(["the wine", "the chats"])("can be asked for again when there was no answer about %s", async (what) => {
    await server.world.openChat(server.ana, server.bo);
    if (what === "the wine") wines.next = [Promise.resolve(new Response("<html>", { status: 502 }))];
    else server.nextRead = [new Response("<html>", { status: 502 })];
    await open();
    expect(alertText()).not.toBeNull();
    expect(chats()).toEqual([]);
    await press("Try again");
    expect([alertText(), chats()]).toEqual([null, ["Ana@ana_test"]]);
  });

  it("gives the wine to the chat when the person leaves the page anyway, and not when they go elsewhere", async () => {
    const chatId = await server.world.openChat(server.ana, server.bo);
    await open();
    const stay = (event: Event) => { if (!(event as CustomEvent<{ asked?: boolean }>).detail.asked) event.preventDefault(); };
    window.addEventListener("terroir:workspace-navigation", stay);
    await press("Ana");
    requestWorkspaceNavigation("/pilot/wines", { asked: true });
    requestWorkspaceNavigation(chatHref(chatId), { asked: true });
    await settle();
    expect(kept(chatId).wine).toBeUndefined();
    await press("Send in a message");
    await press("Ana");
    requestWorkspaceNavigation(chatHref(chatId), { asked: true });
    await settle();
    window.removeEventListener("terroir:workspace-navigation", stay);
    expect(kept(chatId).wine?.wineId).toBe(wineId);
  });

  it("asks the page before its way to join leaves it, and doesn't stand over the answer", async () => {
    await server.world.close(server.bo.accountId);
    await open();
    expect(sheet()?.querySelector('[role="alert"]')?.textContent).toContain("Join");
    let at: string | null | undefined;
    const stay = (event: Event) => { at = focused(); event.preventDefault(); };
    window.addEventListener("terroir:workspace-navigation", stay);
    const link = sheet()!.querySelector<HTMLElement>('a[href="/pilot/people/join"]')!;
    const went = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => { link.dispatchEvent(went); });
    window.removeEventListener("terroir:workspace-navigation", stay);
    expect([went.defaultPrevented, sheet(), at]).toEqual([true, null, "Send in a message"]);
  });

  it("keeps somebody in the sheet when a read that nobody asked for takes away what they are at", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    for (let n = 0; n < INBOX_PAGE; n += 1) await server.world.openChat(await server.world.join({ handle: `friend_${n}`, displayName: `Friend ${n}` }), server.bo);
    const chatId = await server.world.openChat(server.ana, server.bo);
    await mount(Panel({}));
    await click(button("Send in a message"));
    await wait(100);
    server.nextRead = [new Response("<html>", { status: 502 })];
    button("Show more chats").focus();
    await click(button("Show more chats"));
    await wait(100);
    expect(focused()).toBe("Try again");
    await wait(11_000);
    expect(focused()).toBe("Show more chats");
    button("Ana").focus();
    await run(server.world, server.ana, { kind: "leave", chatId, onlyRequest: false });
    await wait(11_000);
    expect(focused()).toMatch(/^Friend/);
    button("Close").focus();
    await server.world.set(server.bo.accountId, { turnedOff: true });
    await wait(11_000);
    expect([focused(), sheet()?.querySelector('[role="alert"]')?.textContent]).toEqual(["Close", "This account is turned off."]);
  });

  it("gives the wine to one chat only, whatever a second tap hits", async () => {
    const other = await server.world.openChat(await server.world.join({ handle: "cai_test", displayName: "Cai" }), server.bo);
    const chatId = await server.world.openChat(server.ana, server.bo);
    await open();
    const now = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 10_000);
    await tap("Ana");
    await tap("Send in a message");
    expect([sheet(), kept(chatId).wine?.wineId, kept(other).wine]).toEqual([null, wineId, undefined]);
    now.mockReturnValue(now() + 401);
    await tap("Send in a message");
    expect(sheet()).not.toBeNull();
  });

  it("says why there is no inbox for this person", async () => {
    await server.world.set(server.bo.accountId, { turnedOff: true });
    await open();
    expect(document.body.textContent).toContain("This account is turned off.");
    expect(chats()).toEqual([]);
    await press("Close");
    expect([sheet(), focused()]).toEqual([null, "Send in a message"]);
  });

  it("closes again, back at its button, and isn't there for a visitor", async () => {
    await open();
    await press("Close");
    expect([focused(), sheet()]).toEqual(["Send in a message", null]);
    await cleanup();
    expect((await mount(Panel({ accountId: null }))).textContent).toBe("");
  });
});

it("keeps one wine in a place, once", () => {
  const me = crypto.randomUUID(), wine = { wineId, editionId: young, words: "Red" };
  giveWine(me, "id=x", wine);
  giveWine(me, "id=x", wine);
  expect(openOutbox(me, "id=x")).toEqual({ draft: "", wine, entries: [] });
  giveWine(me, "id=x", { wineId, editionId: old, words: "Red, 2018" });
  expect(openOutbox(me, "id=x").draft).toBe("Red");
  giveWine(me, "id=x", wine);
  expect(openOutbox(me, "id=x")).toEqual({ draft: "Red, 2018", wine, entries: [] });
  // What the person wrote themselves stays, also where it reads like the wine.
  keepOutbox(me, "id=x", { draft: "Bring this:\nRed\nnot the other", entries: [] });
  giveWine(me, "id=x", wine);
  expect(openOutbox(me, "id=x").draft).toBe("Bring this:\nRed\nnot the other");
});
