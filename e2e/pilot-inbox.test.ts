import type { Locator, Page } from "@playwright/test";
import { assertNoSeriousA11yViolations } from "./a11y";
import { find, newcomer, sheetSays, signIn, signUp, type Newcomer } from "./newcomer";
// This `test` keeps no recordings: a journey types passwords.
import { test } from "./open-inbox";
import { expectSoundPage } from "./sound-page";
import { expect } from "./two-people";

/** The Inbox lane's journeys. It adds to this file; `pnpm verify:phase e2e/pilot-inbox.test.ts` runs it. */
const workspaces = async (page: Page) => {
  const response = await page.request.get("/api/pilot/workspaces");
  return { status: response.status(), accountId: (await response.json() as { accountId?: string }).accountId };
};

test("two people have the inbox open side by side, each as themselves, and one signing out leaves the other signed in", async ({ people: [one, two] }) => {
  for (const { page, accountId } of [one, two]) {
    await expectSoundPage(page, "/pilot/inbox", "Inbox");
    expect(await workspaces(page)).toEqual({ status: 200, accountId });
  }
  expect(one.accountId).not.toBe(two.accountId);

  await one.page.goto("/pilot");
  await one.page.getByRole("button", { name: "Sign out" }).first().click();
  await expect(one.page.getByRole("heading", { name: "Sign in to Terroir" })).toBeVisible();
  expect((await workspaces(one.page)).status).toBe(401);
  expect(await workspaces(two.page)).toEqual({ status: 200, accountId: two.accountId });
});

/** Nothing on these pages takes a press for a moment after what is around it changed. */
async function press(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeEnabled();
  await page.waitForTimeout(500);
  await target.click();
}
const button = (page: Page | Locator, name: string) => page.getByRole("button", { name, exact: true });
const messages = (page: Page) => page.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ has: page.getByRole("button", { name: /^More about / }) });
/** An open chat asks again every few seconds, so what the other person did comes without a reload. */
const SOON = { timeout: 30_000 };
/** `expectSoundPage` looks once the heading is there, which comes before what is read. This waits for `shown` at each width, and leaves the page at a phone's. */
async function expectSoundWith(page: Page, shown: Locator, what: string): Promise<void> {
  for (const [width, height] of [[1440, 900], [320, 640], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await expect(shown).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${what} at ${width} px`).toBeLessThanOrEqual(width);
    await assertNoSeriousA11yViolations(page, `${what} at ${width} px`);
  }
}

async function write(page: Page, to: Pick<Newcomer, "name">, words: string): Promise<void> {
  await page.getByLabel(`Your message to ${to.name}`).fill(words);
  await press(page, button(page, "Send"));
}
/** What the server itself says to this reader: a page could leave out what it should never have been sent. */
async function chatFor(page: Page, chatId: string): Promise<[number, string]> {
  const answer = await page.request.get(`/api/pilot/inbox?view=chat&id=${chatId}`), body = await answer.json() as { code?: string; chat?: { state: string } };
  return [answer.status(), body.code ?? body.chat?.state ?? ""];
}
const me = async (page: Page) => (await page.request.get("/api/pilot/people?view=me")).json() as Promise<{ accountId: string; profile: { memberId: string } }>;
/** What no form of this lane sends: a message that no page offers, or something of another lane, whose form is its own. */
async function tell(page: Page, lane: "clubs" | "inbox" | "producers" | "wines", command: object) {
  const { accountId } = await me(page);
  return page.request.post(`/api/pilot/${lane}`, { headers: { origin: new URL(page.url()).origin }, data: { version: 1, accountId, operationKey: crypto.randomUUID(), command } });
}
async function writeAnyway(page: Page, chatId: string, kind: "chat" | "as_page" | "room" = "chat"): Promise<[number, string]> {
  const from = kind === "chat" ? {} : { from: (await me(page)).profile.memberId };
  const sent = await tell(page, "inbox", { kind: "send", to: { kind, chatId, ...from }, text: "Not wanted here.", wine: null, photos: [] });
  return [sent.status(), (await sent.json() as { code: string }).code];
}
/** Adds a page for a wine as somebody read it off a label. */
async function addWine(page: Page, producer: string, name: string): Promise<string> {
  const sent = await tell(page, "wines", { kind: "add_wine", wine: { producer, name, style: "red", country: "France", region: null, grapes: ["Gamay"] }, vintage: 2019, notThese: [] });
  expect(sent.status(), await sent.text()).toBe(200);
  return (await sent.json() as { result: { wine: { wineId: string } } }).result.wine.wineId;
}

/**
 * Each in a browser of their own, and a third member who has no part in it. Members and chats can't be deleted, so each run
 * leaves its three invented members, one chat and one wine page on the local stack.
 */
test("two people chat, one shares a wine, and after one has left nobody can write there", async ({ openSession }) => {
  test.setTimeout(420_000);
  const ada = newcomer("Ada Example"), bo = newcomer("Bo Example"), cai = newcomer("Cai Example"), tag = ada.handle.slice(-8);
  const adaPage = await openSession(), boPage = await openSession(), caiPage = await openSession();
  for (const [page, person] of [[adaPage, ada], [boPage, bo], [caiPage, cai]] as const) {
    await signUp(page, person);
    await signIn(page, person);
  }
  const [hello, answer, about] = [`Shall we open one on Friday? ${tag}`, `Yes, bring a red. ${tag}`, `What about this one? ${tag}`];

  // Ada finds Bo by the handle and writes. Bo doesn't follow Ada, so it waits as a request.
  await find(adaPage, bo.handle);
  await adaPage.getByRole("list", { name: "People found" }).getByRole("link", { name: new RegExp(bo.name) }).click();
  await press(adaPage, adaPage.getByRole("link", { name: "Write a message" }));
  await expect(adaPage.getByText("This goes as a request: one message, without photos.")).toBeVisible();
  await write(adaPage, bo, hello);
  await adaPage.waitForURL(({ pathname, searchParams }) => pathname === "/pilot/inbox/chat" && searchParams.has("id"));
  const chatId = new URL(adaPage.url()).searchParams.get("id")!;
  await expect(adaPage.getByText("They haven’t answered yet.")).toBeVisible();
  await expect(messages(adaPage)).toHaveCount(1);
  await expect(messages(adaPage).getByText("Seen")).toHaveCount(0);

  // Bo says yes on a phone and answers. Ada's page shows it by itself, and Bo's shows that Ada has seen it.
  await boPage.goto("/pilot/inbox?view=requests");
  await expectSoundWith(boPage, boPage.getByRole("region", { name: "Requests" }).getByText(hello), "the requests");
  await press(boPage, button(boPage, `Say yes to ${ada.name}`));
  await boPage.waitForURL(({ searchParams }) => searchParams.get("id") === chatId);
  await write(boPage, ada, answer);
  await expect(messages(adaPage).filter({ hasText: answer })).toBeVisible(SOON);
  await expect(messages(boPage).filter({ hasText: answer }).getByText("Seen")).toBeVisible(SOON);

  // Ada sends a wine from its page. It waits beside the words until Send is pressed.
  const producer = `Domaine Exemple ${tag}`, wine = `${producer}, Cuvée Modèle`, wineId = await addWine(adaPage, producer, "Cuvée Modèle");
  await adaPage.goto(`/pilot/wines?id=${wineId}`);
  await press(adaPage, button(adaPage, "Send in a message"));
  await press(adaPage, adaPage.getByRole("dialog").getByRole("button", { name: new RegExp(bo.name) }));
  await adaPage.waitForURL(({ searchParams }) => searchParams.get("id") === chatId);
  await expect(button(adaPage, "Take out the wine")).toBeVisible();
  expect(await boPage.request.get(`/api/pilot/inbox?view=chat&id=${chatId}`).then((sent) => sent.text())).not.toContain(wineId);
  await write(adaPage, bo, about);
  const shared = messages(boPage).filter({ hasText: about });
  await expect(shared).toBeVisible(SOON);
  await expectSoundWith(boPage, shared, "the chat");
  await press(boPage, shared.getByRole("link", { name: wine }));
  await expect(boPage.getByRole("heading", { level: 1, name: "Cuvée Modèle" })).toBeVisible();

  // Nobody else gets any of it.
  expect(await chatFor(caiPage, chatId)).toEqual([404, "INBOX_NOT_FOUND"]);
  expect(await writeAnyway(caiPage, chatId)).toEqual([404, "INBOX_NOT_FOUND"]);

  // Bo leaves. For Bo the chat is gone, and Ada can read it and not write in it.
  await boPage.goto(`/pilot/inbox/chat?id=${chatId}`);
  await press(boPage, button(boPage, "Leave chat"));
  await press(boPage, boPage.getByRole("group", { name: "Leave this chat?" }).getByRole("button", { name: "Leave chat" }));
  await boPage.waitForURL(({ pathname }) => pathname === "/pilot/inbox");
  await expect(boPage.getByText("No chats yet.")).toBeVisible();
  expect(await chatFor(boPage, chatId)).toEqual([404, "INBOX_NOT_FOUND"]);
  await expect(adaPage.getByText("You can read this chat, but you can’t write in it now.")).toBeVisible(SOON);
  await expect(adaPage.getByLabel(`Your message to ${bo.name}`)).toHaveCount(0);
  await expect(messages(adaPage)).toContainText([hello, answer, about]);
  await expectSoundWith(adaPage, messages(adaPage).getByRole("link", { name: wine }), "the closed chat");
  expect(await chatFor(adaPage, chatId)).toEqual([200, "closed"]);
  expect([await writeAnyway(adaPage, chatId), await writeAnyway(boPage, chatId)]).toEqual([[409, "INBOX_CLOSED"], [404, "INBOX_NOT_FOUND"]]);
});

/** What the server itself has to tell this reader, by its kind and who did it, and how many of them are new. */
async function noticesFor(page: Page): Promise<[string[], number]> {
  const [list, counts] = await Promise.all(["notices", "counts"].map(async (view) => (await page.request.get(`/api/pilot/inbox?view=${view}`)).json()));
  return [(list as { rows: { kind: string; by: { displayName: string } | null }[] }).rows.map(({ kind, by }) => `${kind} ${by?.displayName}`), (counts as { notices: number }).notices];
}

/** Each run leaves its two invented members, a block between them and two notices that were taken back on the local stack. */
test("somebody asks to follow another, each is told of what the other did, and a block takes that back", async ({ openSession }) => {
  test.setTimeout(300_000);
  const ada = newcomer("Ada Example"), bo = newcomer("Bo Example");
  const adaPage = await openSession(), boPage = await openSession();
  for (const [page, person] of [[adaPage, ada], [boPage, bo]] as const) {
    await signUp(page, person);
    await signIn(page, person);
    await page.setViewportSize({ width: 390, height: 844 });
  }
  const tab = (page: Page) => page.getByRole("navigation", { name: "Inbox" }).getByRole("link", { name: /^Notices/ });
  const notice = (page: Page) => page.getByRole("region", { name: "Notices" }).getByRole("listitem");
  const none = (page: Page) => page.getByText("No notices. When somebody follows you");

  // Bo has the chats open, and the count comes by itself.
  await boPage.goto("/pilot/inbox");
  await expect(tab(boPage)).toHaveText("Notices");
  await find(adaPage, bo.handle);
  await adaPage.getByRole("list", { name: "People found" }).getByRole("link", { name: new RegExp(bo.name) }).click();
  await adaPage.waitForURL(({ searchParams }) => searchParams.has("id"));
  const boId = new URL(adaPage.url()).searchParams.get("id")!;
  await press(adaPage, button(adaPage, "Ask to follow"));
  await expect(adaPage.getByText("You asked to follow them.")).toBeVisible();
  await expect(tab(boPage)).toHaveText("Notices1 new", SOON);

  // To look at them is enough, and the next visit shows none of them as new.
  await press(boPage, tab(boPage));
  await expect(notice(boPage)).toContainText([`New: ${ada.name} asks to follow you`]);
  await expect(tab(boPage)).toHaveText("Notices");
  await expectSoundWith(boPage, notice(boPage), "the notices");
  expect(await noticesFor(boPage)).toEqual([[`follow_asked ${ada.name}`], 0]);
  await boPage.reload();
  await expect(notice(boPage)).toContainText([`${ada.name} asks to follow you`]);
  await expect(notice(boPage)).not.toContainText("New:");

  // It leads to where the yes is. Ada hears of that on the page that is open, and Bo's is settled.
  await adaPage.goto("/pilot/inbox?view=notices");
  await expect(none(adaPage)).toBeVisible();
  await press(boPage, notice(boPage).getByRole("link"));
  await boPage.waitForURL(({ pathname }) => pathname === "/pilot/people");
  await press(boPage, boPage.getByRole("button", { name: new RegExp(`^Let them follow: .*${ada.name}`) }));
  await expect(notice(adaPage)).toContainText([`New: ${bo.name} said yes, so you follow them now`], SOON);
  await expect.poll(() => noticesFor(adaPage)).toEqual([[`follow_accepted ${bo.name}`], 0]);
  expect(await noticesFor(boPage)).toEqual([[], 0]);
  await boPage.goto("/pilot/inbox?view=notices");
  await expect(none(boPage)).toBeVisible();

  // Bo blocks Ada, who is on that notice with the keyboard. It goes, and the keyboard goes on at what the page says then.
  const link = notice(adaPage).getByRole("link");
  await expect(link).toHaveAttribute("href", `/pilot/people?id=${boId}`);
  await link.focus();
  // A page that nobody touches asks less often.
  await adaPage.keyboard.press("Shift");
  await find(boPage, ada.handle);
  await boPage.getByRole("list", { name: "People found" }).getByRole("link", { name: new RegExp(ada.name) }).click();
  await press(boPage, button(boPage, "Block or mute"));
  await sheetSays(boPage, "Block this person?");
  await button(boPage, "Block").click();
  await sheetSays(boPage, "Blocked");
  await expect(none(adaPage)).toBeFocused(SOON);
  await expect(notice(adaPage)).toHaveCount(0);
  expect(await noticesFor(adaPage)).toEqual([[], 0]);
});

/** A command of another lane that has to work. */
async function done<Answer>(page: Page, lane: "clubs" | "producers", command: object): Promise<Answer> {
  const sent = await tell(page, lane, command);
  expect(sent.status(), await sent.text()).toBe(200);
  return sent.json() as Promise<Answer>;
}
const fromProducers = async (page: Page, query: string) => (await (await page.request.get(`/api/pilot/producers?${query}`)).json() as { body: unknown }).body;

/**
 * Two people who run a producer's page, and somebody who writes to it. That one is made a moderator for as long as the yes to
 * the claim takes, to keep this to three sign-ins. Each run leaves its three invented members, one producer and one chat on the
 * local stack.
 */
test("somebody writes to a producer, its team answers as the producer, and whoever is off the team loses it at once", async ({ openSession, moderators }) => {
  test.setTimeout(420_000);
  const ada = newcomer("Ada Example"), bea = newcomer("Bea Example"), vic = newcomer("Vic Example"), tag = vic.handle.slice(-8), producer = `Bodega Ejemplo ${tag}`;
  const adaPage = await openSession(), beaPage = await openSession(), vicPage = await openSession();
  for (const [page, person] of [[adaPage, ada], [beaPage, bea], [vicPage, vic]] as const) {
    await signUp(page, person);
    await signIn(page, person);
    await page.setViewportSize({ width: 390, height: 844 });
  }
  const [question, answer, second, thanks] = [`Do you ship to Porto? ${tag}`, `We do, in May. ${tag}`, `The red goes first. ${tag}`, `Two cases, please. ${tag}`];

  const { pageId } = await done<{ pageId: string }>(adaPage, "producers", { kind: "add_page", name: producer, country: "ES" });
  const { claimId } = await done<{ claimId: string }>(adaPage, "producers", { kind: "claim", pageId, statement: "I make the wine here." });
  moderators.appoint(vic.handle);
  await done(vicPage, "producers", { kind: "decide_claim", claimId, accept: true, note: "An invented reason.", claimsSeen: 1 });
  moderators.dismiss(vic.handle);
  const [adaId, beaId] = [(await me(adaPage)).profile.memberId, (await me(beaPage)).profile.memberId];
  await done(adaPage, "producers", { kind: "invite", pageId, memberId: beaId, role: "writer" });
  const { rows: [{ inviteId }] } = await fromProducers(beaPage, "view=my_invites") as { rows: { inviteId: string }[] };
  await done(beaPage, "producers", { kind: "answer_invite", pageId, inviteId, accept: true });

  // Vic writes to the page. It needs no yes, and waits for an answer.
  await vicPage.goto(`/pilot/inbox/chat?page=${pageId}`);
  await expect(vicPage.getByText("Everybody who runs this page can read this and answer.")).toBeVisible();
  await write(vicPage, { name: producer }, question);
  await vicPage.waitForURL(({ searchParams }) => searchParams.has("id"));
  const chatId = new URL(vicPage.url()).searchParams.get("id")!;
  await expect(messages(vicPage)).toContainText([question]);

  // Ada finds it beside her own chats, and answers as the page. Vic's page shows that by itself.
  const rows = (page: Page) => page.getByRole("region", { name: "Messages to this producer" }).getByRole("listitem");
  await adaPage.goto("/pilot/inbox");
  const own = (page: Page) => page.getByRole("navigation", { name: "Producers you run" }).getByRole("link");
  await expect(own(adaPage)).toHaveText(`${producer}1 with new messages`);
  await press(adaPage, own(adaPage));
  await adaPage.waitForURL(`/pilot/inbox?page=${pageId}`);
  await expect(rows(adaPage)).toContainText([`${vic.name}`]);
  await expectSoundWith(adaPage, rows(adaPage).getByText("Not answered yet"), "what was written to the producer");
  await press(adaPage, rows(adaPage).getByRole("link"));
  await adaPage.waitForURL(({ searchParams }) => searchParams.get("id") === chatId);
  await expect(adaPage.getByText(`You answer as ${producer}.`)).toBeVisible();
  await write(adaPage, vic, answer);
  await expect(messages(vicPage).filter({ hasText: answer })).toBeVisible(SOON);
  await expectSoundWith(vicPage, messages(vicPage).filter({ hasText: answer }), "the chat with a producer");

  // Bea reads who of them answered, and adds to it. Her list moves down once her pages stand above it, and takes no press then.
  await beaPage.goto(`/pilot/inbox?page=${pageId}`);
  await expect(own(beaPage)).toBeVisible();
  await expect(rows(beaPage)).toContainText([`${ada.name}: ${answer}`]);
  await press(beaPage, rows(beaPage).getByRole("link"));
  await write(beaPage, vic, second);
  // A page that nobody touches asks less often.
  await vicPage.keyboard.press("Shift");
  await expect(messages(vicPage)).toContainText([question, answer, second], SOON);

  // Nothing that Vic is sent tells who answered, or that it was two people.
  const reads = [await vicPage.request.get(`/api/pilot/inbox?view=chat&id=${chatId}`), await vicPage.request.get("/api/pilot/inbox?view=chats")];
  expect(reads.map((read) => read.status())).toEqual([200, 200]);
  for (const text of [await vicPage.content(), ...await Promise.all(reads.map((read) => read.text()))]) {
    expect(text).toContain(second);
    for (const trace of [adaId, beaId, ...[ada, bea].flatMap(({ name, handle, email }) => [name, handle, email])]) expect(text).not.toContain(trace);
  }
  expect((await vicPage.request.get(`/api/pilot/inbox?view=page_chats&pageId=${pageId}`)).status()).toBe(403);

  // Vic writes again, and Bea hears of it on the page that is open.
  await write(vicPage, { name: producer }, thanks);
  await expect(messages(beaPage).filter({ hasText: thanks })).toBeVisible(SOON);
  await expectSoundWith(beaPage, messages(beaPage).filter({ hasText: thanks }), "the chat for the team");

  // Off the team, the open page loses it without a reload, and the server answers nothing more.
  const { members } = await fromProducers(adaPage, `view=team&id=${pageId}`) as { members: { memberId: string; placeId: string }[] };
  const { placeId } = members.find(({ memberId }) => memberId === beaId)!;
  await done(adaPage, "producers", { kind: "remove_member", pageId, memberId: beaId, placeId });
  expect(await chatFor(beaPage, chatId)).toEqual([404, "INBOX_NOT_FOUND"]);
  expect(await writeAnyway(beaPage, chatId, "as_page")).toEqual([404, "INBOX_NOT_FOUND"]);
  await expect(beaPage.getByText("We can’t find that chat.")).toBeVisible(SOON);
  await expect(beaPage.getByText(tag)).toHaveCount(0);
  await beaPage.goto(`/pilot/inbox?page=${pageId}`);
  await expect(beaPage.getByText("You aren't on this producer's team.")).toBeVisible();
  await expect(rows(beaPage)).toHaveCount(0);

  // Vic leaves. What was said stays with the team, Bea's answer with it, and nobody can answer there.
  await press(vicPage, button(vicPage, "Leave chat"));
  await press(vicPage, vicPage.getByRole("group", { name: "Leave this chat?" }).getByRole("button", { name: "Leave chat" }));
  await vicPage.waitForURL(({ pathname }) => pathname === "/pilot/inbox");
  await expect(vicPage.getByText("No chats yet.")).toBeVisible();
  await adaPage.keyboard.press("Shift");
  await expect(adaPage.getByText("Nobody can answer here now.")).toBeVisible(SOON);
  await expect(adaPage.getByRole("list", { name: "Messages" }).getByRole("listitem")).toContainText([question, answer, second, thanks]);
  await expect(adaPage.getByLabel(`Your message to ${vic.name}`)).toHaveCount(0);
  expect([await writeAnyway(adaPage, chatId, "as_page"), await writeAnyway(vicPage, chatId)]).toEqual([[409, "INBOX_CLOSED"], [404, "INBOX_NOT_FOUND"]]);
});

/**
 * Three people in a club, whose own pages are the Clubs lane's. Each run leaves its three invented members, one club and its room on
 * the local stack.
 */
test("the people in a club write in its room, each finds what they may, and whoever is put out finds nothing more", async ({ openSession }) => {
  test.setTimeout(420_000);
  const ada = newcomer("Ada Example"), bo = newcomer("Bo Example"), cai = newcomer("Cai Example"), tag = ada.handle.slice(-8), club = `Example Tasters ${tag}`;
  const adaPage = await openSession(), boPage = await openSession(), caiPage = await openSession();
  for (const [page, person] of [[adaPage, ada], [boPage, bo], [caiPage, cai]] as const) {
    await signUp(page, person);
    await signIn(page, person);
    await page.setViewportSize({ width: 390, height: 844 });
  }
  const [welcome, answer, hello, late] = [`Welcome, both. ${tag}`, `Who brings glasses? ${tag}`, `I bring six. ${tag}`, `And a decanter. ${tag}`];

  // Ada starts a club, and Bo comes in. The address with the club leads to its room, and nobody else gets in by it.
  const { clubId } = await done<{ clubId: string }>(adaPage, "clubs", { kind: "start_club", name: club, about: null, area: null, access: "public" });
  await done(boPage, "clubs", { kind: "join_club", clubId });
  const room = (page: Page) => page.getByRole("region", { name: "About this chat" });
  await adaPage.goto(`/pilot/inbox/chat?club=${clubId}`);
  await adaPage.waitForURL(({ searchParams }) => searchParams.has("id"));
  const chatId = new URL(adaPage.url()).searchParams.get("id")!;
  await expect(room(adaPage).getByRole("link", { name: club })).toHaveAttribute("href", `/pilot/clubs/club?id=${clubId}`);
  await write(adaPage, { name: club }, welcome);
  await expect(messages(adaPage)).toContainText([welcome]);
  await caiPage.goto(`/pilot/inbox/chat?club=${clubId}`);
  await expect(caiPage.getByText("You can’t open this chat now.")).toBeVisible();
  expect([await chatFor(caiPage, chatId), await writeAnyway(caiPage, chatId, "room")]).toEqual([[404, "INBOX_NOT_FOUND"], [404, "INBOX_NOT_FOUND"]]);

  // Bo finds it with the other chats. Cai comes in after that, and finds only what is written from then on.
  await boPage.goto("/pilot/inbox");
  const row = boPage.getByRole("region", { name: "Chats" }).getByRole("listitem");
  await expect(row).toContainText([club]);
  await expect(row).toContainText([`${ada.name}: ${welcome}`]);
  await press(boPage, row.getByRole("link"));
  await boPage.waitForURL(({ searchParams }) => searchParams.get("id") === chatId);
  await done(caiPage, "clubs", { kind: "join_club", clubId });
  await write(boPage, { name: club }, answer);
  await expect(messages(adaPage)).toContainText([welcome, answer], SOON);
  await caiPage.goto(`/pilot/inbox/chat?club=${clubId}`);
  await expect(messages(caiPage)).toContainText([answer]);
  await expect(messages(caiPage)).toHaveCount(1);
  await write(caiPage, { name: club }, hello);
  await expect(messages(adaPage)).toContainText([welcome, `${bo.name}${answer}`, `${cai.name}${hello}`], SOON);
  await expectSoundWith(adaPage, messages(adaPage).filter({ hasText: hello }), "the room of a club");

  await boPage.keyboard.press("Shift");
  await expect(messages(boPage)).toContainText([welcome, answer, hello], SOON);

  // Cai blocks Bo from a message. Neither finds what the other writes any more, and Ada finds all of it.
  const his = messages(caiPage).filter({ hasText: answer });
  await press(caiPage, his.getByRole("button", { name: `More about the message from ${bo.name}` }));
  await press(caiPage, his.getByRole("button", { name: "Block or mute" }));
  await sheetSays(caiPage, "Block this person?");
  await button(caiPage, "Block").click();
  await sheetSays(caiPage, "Blocked");
  await caiPage.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await expect(his).toHaveCount(0, SOON);
  await expect(messages(caiPage)).toContainText([hello]);
  await boPage.keyboard.press("Shift");
  await write(boPage, { name: club }, late);
  await expect(messages(boPage)).toContainText([welcome, answer, late]);
  await expect(messages(boPage).filter({ hasText: hello })).toHaveCount(0, SOON);
  await adaPage.keyboard.press("Shift");
  await expect(messages(adaPage)).toContainText([welcome, answer, hello, late], SOON);
  for (const [page, finds, never, unnamed] of [[caiPage, hello, late, bo], [boPage, late, hello, cai]] as const) {
    const read = await page.request.get(`/api/pilot/inbox?view=chat&id=${chatId}`), text = await read.text();
    expect(read.status()).toBe(200);
    expect(text).toContain(finds);
    expect(text).not.toContain(never);
    // Not even that something was left out.
    expect(text).not.toContain(unnamed.name);
  }

  // Ada puts Bo out. The server answers nothing more. What the open page showed stays for a report, until it is opened again.
  await done(adaPage, "clubs", { kind: "remove_person", clubId, memberId: (await me(boPage)).profile.memberId, from: "member" });
  expect([await chatFor(boPage, chatId), await writeAnyway(boPage, chatId, "room")]).toEqual([[404, "INBOX_NOT_FOUND"], [404, "INBOX_NOT_FOUND"]]);
  await boPage.keyboard.press("Shift");
  await expect(boPage.getByText("You aren’t in this chat any more, or it isn’t there now.")).toBeVisible(SOON);
  await expect(boPage.getByLabel(`Your message to ${club}`)).toHaveCount(0);
  await expect(messages(boPage)).toContainText([welcome, answer, late]);
  await boPage.reload();
  await expect(boPage.getByText("We can’t find that chat.")).toBeVisible();
  await expect(boPage.getByText(tag)).toHaveCount(0);

  // The club closes. Those who are in it can still read its room, and nobody writes there.
  await done(adaPage, "clubs", { kind: "close_club", clubId });
  await caiPage.reload();
  await expect(caiPage.getByText("This club is closed, so nobody can write here any more.")).toBeVisible();
  await expect(messages(caiPage)).toContainText([hello]);
  await expect(caiPage.getByLabel(`Your message to ${club}`)).toHaveCount(0);
  expect([await chatFor(caiPage, chatId), await writeAnyway(caiPage, chatId, "room")]).toEqual([[200, "closed"], [409, "INBOX_CLOSED"]]);
});
