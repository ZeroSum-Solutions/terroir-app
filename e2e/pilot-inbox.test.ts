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

async function write(page: Page, to: Newcomer, words: string): Promise<void> {
  await page.getByLabel(`Your message to ${to.name}`).fill(words);
  await press(page, button(page, "Send"));
}
/** What the server itself says to this reader: a page could leave out what it should never have been sent. */
async function chatFor(page: Page, chatId: string): Promise<[number, string]> {
  const answer = await page.request.get(`/api/pilot/inbox?view=chat&id=${chatId}`), body = await answer.json() as { code?: string; chat?: { state: string } };
  return [answer.status(), body.code ?? body.chat?.state ?? ""];
}
/** A message that no page offers to send. */
async function writeAnyway(page: Page, chatId: string): Promise<[number, string]> {
  const { accountId } = await (await page.request.get("/api/pilot/people?view=me")).json() as { accountId: string };
  const sent = await page.request.post("/api/pilot/inbox", { headers: { origin: new URL(page.url()).origin }, data: {
    version: 1, accountId, operationKey: crypto.randomUUID(), command: { kind: "send", to: { kind: "chat", chatId }, text: "Not wanted here.", wine: null, photos: [] },
  } });
  return [sent.status(), (await sent.json() as { code: string }).code];
}
/** Adds a page for a wine as somebody read it off a label. Its form is the Wines lane's. */
async function addWine(page: Page, producer: string, name: string): Promise<string> {
  const { accountId } = await (await page.request.get("/api/pilot/people?view=me")).json() as { accountId: string };
  const sent = await page.request.post("/api/pilot/wines", { headers: { origin: new URL(page.url()).origin }, data: {
    version: 1, accountId, operationKey: crypto.randomUUID(), command: { kind: "add_wine", wine: { producer, name, style: "red", country: "France", region: null, grapes: ["Gamay"] }, vintage: 2019, notThese: [] },
  } });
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

/**
 * No page has a button to follow somebody yet, so Ada asks past it. Each run leaves its two invented members, a block between
 * them and two notices that were taken back on the local stack.
 */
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
  const boId = new URL(adaPage.url()).searchParams.get("id")!, { accountId } = await (await adaPage.request.get("/api/pilot/people?view=me")).json() as { accountId: string };
  const asked = await adaPage.request.post("/api/pilot/people", { headers: { origin: new URL(adaPage.url()).origin }, data: { version: 1, kind: "follow", accountId, operationKey: crypto.randomUUID(), memberId: boId } });
  expect([asked.status(), await asked.json()]).toEqual([200, expect.objectContaining({ relation: { iFollow: "requested", followsMe: "no" } })]);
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
