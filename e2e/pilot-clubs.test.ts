import type { Locator, Page, Request } from "@playwright/test";
import { assertNoSeriousA11yViolations } from "./a11y";
import { newcomer, signIn, signUp } from "./newcomer";
// This `test` keeps no recordings: the journey types passwords.
import { meetAt, test } from "./open-clubs";
import { expectSoundPage } from "./sound-page";
import { expect } from "./two-people";

/** The Clubs lane's journeys. It adds to this file; `pnpm verify:phase e2e/pilot-clubs.test.ts` runs it. */

/** What each page is still reading. */
const reading = new WeakMap<Page, Set<Request>>();
function watchReads(page: Page): void {
  const open = new Set<Request>();
  reading.set(page, open);
  page.on("request", (sent) => {
    // What a page that goes away had asked for may never be heard of again.
    if (sent.isNavigationRequest() && sent.frame() === page.mainFrame()) open.clear();
    if (sent.resourceType() === "fetch") open.add(sent);
  });
  page.on("requestfinished", (sent) => { open.delete(sent); });
  page.on("requestfailed", (sent) => { open.delete(sent); });
}
/** Nothing here takes a press within 400 ms after what is around it changed, so that a double tap decides nothing. This waits until the page has read everything and then stood still for longer. */
async function press(page: Page, target: Locator): Promise<void> {
  await standStill(page, target);
  await target.click();
}
async function standStill(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeEnabled();
  do {
    await expect.poll(() => reading.get(page)?.size, { message: "the page reads on", timeout: 20_000 }).toBe(0);
    await page.evaluate(() => new Promise<void>((settled, failed) => {
      const late = setTimeout(() => failed(new Error("the page never stands still")), 20_000);
      const still = () => { changes.disconnect(); clearTimeout(late); settled(); };
      let timer = setTimeout(still, 500);
      const changes = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(still, 500); });
      changes.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    }));
  } while (reading.get(page)!.size > 0);
}
const button = (page: Page | Locator, name: string | RegExp) => page.getByRole("button", { name, exact: true });
const link = (page: Page | Locator, name: string | RegExp) => page.getByRole("link", { name, exact: true });
async function choose(page: Page, target: Locator): Promise<void> {
  await press(page, target);
  await expect(target).toBeChecked();
}
/** A question that stands in place of its button, and the answer to it. */
async function sayYes(page: Page, name: string, yes: string): Promise<void> {
  await press(page, button(page, name));
  await press(page, button(page.getByRole("group", { name }), yes));
}
/** `expectSoundPage` looks once the heading is there, which comes before what is read. This waits for `shown` at each width, and leaves the page at a phone's. */
async function expectSoundWith(page: Page, shown: Locator, what: string): Promise<void> {
  for (const [width, height] of [[1440, 900], [320, 640], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await expect(shown).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${what} at ${width} px`).toBeLessThanOrEqual(width);
    await assertNoSeriousA11yViolations(page, `${what} at ${width} px`);
  }
}
/** A visitor opens a page under Clubs and is asked for their age first. */
async function sayAge(page: Page, under: string): Promise<void> {
  await page.goto(`/pilot/clubs${under}`);
  await button(page, "Yes, I'm 21 or older").click();
  await page.waitForURL(({ pathname }) => pathname !== "/pilot/age");
}

/** What the server itself answers this reader about tastings: a page could leave out what it should never have been sent. */
async function read(page: Page, query: string): Promise<string> {
  const answer = await page.request.get(`/api/pilot/clubs/events?${query}`), text = await answer.text();
  // A refusal holds no secret either, and would prove nothing.
  expect(answer.status(), text).toBe(200);
  return text;
}
const refusalOf = async (page: Page, query: string) => (await (await page.request.get(`/api/pilot/clubs/events?${query}`)).json() as { code?: string }).code;
const accountOf = async (page: Page) => (await (await page.request.get("/api/pilot/people?view=me")).json() as { accountId: string }).accountId;
/** A yes or a no that no page offers to send just then. */
async function sayAnyway(page: Page, eventId: string, coming: boolean): Promise<[number, string | undefined]> {
  const sent = await page.request.post("/api/pilot/clubs/events", { headers: { origin: new URL(page.url()).origin }, data: {
    version: 1, accountId: await accountOf(page), operationKey: crypto.randomUUID(), command: { kind: "answer_event", eventId, coming },
  } });
  return [sent.status(), (await sent.json() as { code?: string }).code];
}
/** Adds a page for a wine as somebody read it off a label. Its form is the Wines lane's. */
async function addWine(page: Page, producer: string, name: string): Promise<void> {
  const sent = await page.request.post("/api/pilot/wines", { headers: { origin: new URL(page.url()).origin }, data: {
    version: 1, accountId: await accountOf(page), operationKey: crypto.randomUUID(),
    command: { kind: "add_wine", wine: { producer, name, style: "red", country: "France", region: null, grapes: ["Gamay"] }, vintage: 2019, notThese: [] },
  } });
  expect(sent.status(), await sent.text()).toBe(200);
}

const MINUTE = 60_000;
/** Its clocks never change, so no time there is skipped or comes twice. */
const ZONE = "Asia/Tokyo";
const clockAt = (moment: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: ZONE, dateStyle: "short", timeStyle: "short" }).format(moment).replace(" ", "T");
/** The next full minute that leaves a minute to save it and to look once more before it starts. */
const soon = () => Math.ceil((Date.now() + MINUTE) / MINUTE) * MINUTE;

test("a visitor says their age, and then can open clubs, one club and one tasting", async ({ page }) => {
  await sayAge(page, "");
  await expectSoundPage(page, "/pilot/clubs", "Clubs");
  await expectSoundPage(page, "/pilot/clubs/club?id=club-1", "Club");
  await expectSoundPage(page, "/pilot/clubs/event?id=event-1", "Tasting");
});

/**
 * Three members and a visitor, each in a browser of their own. Members, clubs and wine pages can't be deleted, so each run leaves its
 * three invented members, two wine pages and a club, with its tasting and two notes, on the local stack. The club is closed, unless the
 * run failed before its end. It waits until the tasting starts: up to two minutes, and a quarter more until the pages say so.
 */
test("a club holds a blind tasting: two want the last seat and one gets it, a second seat comes free, and those who came share their notes", async ({ openSession }) => {
  test.setTimeout(480_000);
  const ada = newcomer("Ada Example"), bea = newcomer("Bea Example"), cai = newcomer("Cai Example"), tag = ada.handle.slice(-8);
  const adaPage = await openSession(), beaPage = await openSession(), caiPage = await openSession(), visitor = await openSession();
  for (const [page, person] of [[adaPage, ada], [beaPage, bea], [caiPage, cai]] as const) {
    watchReads(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await signUp(page, person);
    await signIn(page, person);
  }
  const club = `Example Tasters ${tag}`, title = `An evening in the dark ${tag}`, address = `1 Example Street, the green door ${tag}`;
  const [one, two] = [`Cuvée Une ${tag}`, `Cuvée Deux ${tag}`], producer = `Domaine Exemple ${tag}`;

  // Ada starts a club and plans a blind tasting in it, with one seat.
  for (const name of [one, two]) await addWine(adaPage, producer, name);
  await adaPage.goto("/pilot/clubs");
  await press(adaPage, link(adaPage, "Start a club"));
  await adaPage.getByLabel("Name of the club").fill(club);
  await choose(adaPage, adaPage.getByRole("radio", { name: /^Open to everyone/ }));
  await press(adaPage, button(adaPage, "Start the club"));
  await expect(adaPage.getByRole("heading", { level: 1, name: club })).toBeVisible();
  // The first answer about tastings: the server may still have to build that route.
  await expect(adaPage.getByText("No tastings are planned.")).toBeVisible({ timeout: 30_000 });
  await expectSoundWith(adaPage, adaPage.getByText("No tastings are planned."), "the new club");
  await press(adaPage, link(adaPage, "Plan a tasting"));
  await adaPage.getByLabel("Name of the tasting").fill(title);
  await adaPage.getByLabel("When does it start?").fill(clockAt(Date.now() + 2 * 24 * 60 * MINUTE));
  await adaPage.getByLabel("Whose clock is that?").selectOption(ZONE);
  await adaPage.getByLabel("Seats (optional)").fill("1");
  await adaPage.getByLabel("Address (optional)").fill(address);
  await choose(adaPage, adaPage.getByRole("checkbox", { name: /^A blind tasting/ }));
  await expectSoundWith(adaPage, button(adaPage, "Plan the tasting"), "the form for a tasting");
  await press(adaPage, button(adaPage, "Plan the tasting"));
  await expect(adaPage.getByText("The tasting is planned.")).toBeVisible();
  await expect(adaPage.getByRole("heading", { level: 1, name: title })).toBeVisible();
  const eventId = new URL(adaPage.url()).searchParams.get("id")!;

  // Two wines go on the list, each found by its name.
  await press(adaPage, link(adaPage, "Add wines"));
  for (const name of [one, two]) {
    await press(adaPage, button(adaPage, "Add a wine"));
    const sheet = adaPage.getByRole("dialog");
    await sheet.getByLabel("Producer, wine or year").fill(name);
    await press(adaPage, button(sheet, "Find wines"));
    await press(adaPage, sheet.getByRole("list", { name: "Wines that can go on the list" }).getByRole("button", { name: new RegExp(name) }));
    await press(adaPage, button(sheet, "2019"));
    await expect(sheet).toHaveCount(0);
  }
  await expectSoundWith(adaPage, button(adaPage, `Take off: ${producer}, ${two}, 2019`), "the list of wines");
  await press(adaPage, button(adaPage, "Save the list"));
  await expect(adaPage.getByText("The list is saved.")).toBeVisible();
  await expect(adaPage.getByText("Covered for everyone but organisers")).toHaveCount(2);

  // Who isn't in the club can read of it, and can't come. Both find the club and join it.
  await beaPage.goto(`/pilot/clubs/event?id=${eventId}`);
  await expect(beaPage.getByText("Only members of the club can come.")).toBeVisible();
  expect(await sayAnyway(beaPage, eventId, true)).toEqual([403, "EVENTS_NOT_MEMBER"]);
  for (const page of [beaPage, caiPage]) {
    await page.goto("/pilot/clubs");
    await page.getByLabel("Name, town or region").fill(club);
    await press(page, button(page, "Search"));
    await press(page, page.getByRole("link", { name: new RegExp(`^${club}`) }));
    await press(page, button(page, "Join this club"));
    await expect(page.getByText("You’re in.")).toBeVisible();
    await press(page, page.getByRole("link", { name: new RegExp(`^${title}`) }));
    await expect(button(page, "I’m coming")).toBeVisible();
  }

  // Both say yes, and both yeses are under way in the database before either is stored. One has the seat, and the other waits for it.
  const both = [beaPage, caiPage], yes = (page: Page) => button(page, "I’m coming");
  await Promise.all(both.map((page) => standStill(page, yes(page))));
  await meetAt(eventId, both.length, async () => { await Promise.all(both.map((page) => yes(page).click())); });
  const hasSeat = (page: Page) => page.getByText("You have a seat", { exact: true }), waits = (page: Page) => page.getByText("You’re waiting for a seat", { exact: true });
  for (const page of [beaPage, caiPage]) await expect(hasSeat(page).or(waits(page))).toBeVisible();
  const people = [{ page: beaPage, who: bea }, { page: caiPage, who: cai }], [first, second] = await hasSeat(beaPage).isVisible() ? people : people.reverse();
  await expect(hasSeat(first.page)).toBeVisible();
  await expect(waits(second.page)).toBeVisible();
  // Each page read the tasting again after its own yes, and maybe before the other's.
  for (const page of [adaPage, first.page]) {
    await page.reload();
    await expect(page.getByText("1 of 1 seat taken, 1 waiting")).toBeVisible();
  }
  // Ada reads who comes and who waits.
  const guestsOf = (page: Page) => page.locator("section").filter({ has: page.getByRole("heading", { level: 2, name: "Who is coming" }) });
  const waiting = guestsOf(adaPage).locator("div").filter({ has: adaPage.getByRole("heading", { level: 3, name: "Waiting for a seat" }) }).last();
  await expect(waiting).toContainText(second.who.name);
  await expect(waiting).not.toContainText(first.who.name);
  await expect(guestsOf(adaPage)).toContainText(first.who.name);

  // The address and the names are for who has a seat, and what is in the glasses is for Ada alone.
  await expectSoundWith(first.page, first.page.getByText(address), "the tasting, for somebody who comes");
  await expect(guestsOf(first.page)).toContainText(first.who.name);
  await expect(guestsOf(first.page)).not.toContainText(second.who.name);
  await expect(guestsOf(second.page)).toHaveCount(0);
  const event = `view=event&eventId=${eventId}`, guests = `view=guests&eventId=${eventId}&list=going`;
  for (const { page } of people) expect(await read(page, event)).not.toContain(producer);
  await sayAge(visitor, `/event?id=${eventId}`);
  await expectSoundWith(visitor, visitor.getByText("Sign in to come to this tasting."), "the tasting, for a visitor");
  for (const page of [second.page, visitor]) {
    const text = await read(page, event);
    for (const secret of [address, producer]) expect(text).not.toContain(secret);
  }
  expect(await read(first.page, guests)).toContain(first.who.name);
  expect(await refusalOf(second.page, guests)).toBe("EVENTS_NOT_GUEST");
  expect(await refusalOf(visitor, guests)).toBe("SETUP_AUTH_REQUIRED");

  // The seat is given up and goes to who waits, and the address with it. A change of mind waits behind.
  await sayYes(first.page, "I can’t come", "Give it up");
  await expect(first.page.getByText("You’re not coming.")).toBeVisible();
  expect(await read(first.page, event)).not.toContain(address);
  await second.page.reload();
  await expect(hasSeat(second.page)).toBeVisible();
  await expect(second.page.getByText(address)).toBeVisible();
  await press(first.page, button(first.page, "Wait for a seat"));
  await expect(waits(first.page)).toBeVisible();

  // With a second seat both come. Nobody can lose a seat to a smaller number, and the tasting is about to start.
  const change = async (seats: string) => {
    await adaPage.getByLabel("Seats (optional)").fill(seats);
    await press(adaPage, button(adaPage, "Save"));
  };
  await press(adaPage, link(adaPage, "Change the tasting"));
  await change("2");
  await expect(adaPage.getByText("Your changes are saved.")).toBeVisible();
  await expect(adaPage.getByText("2 of 2 seats taken")).toBeVisible();
  await press(adaPage, link(adaPage, "Change the tasting"));
  await change("1");
  await expect(adaPage.getByText("More people are coming than that. Nothing was saved.")).toBeVisible();
  await adaPage.getByLabel("When does it start?").fill(clockAt(soon()));
  await change("2");
  await expect(adaPage.getByText("Your changes are saved.")).toBeVisible();
  for (const { page } of people) {
    await page.reload();
    await expect(hasSeat(page)).toBeVisible();
    await expect(button(page, "Notes about wine 1")).toHaveCount(0);
    for (const { who } of people) await expect(guestsOf(page)).toContainText(who.name);
  }

  // It starts, and the pages say so by themselves. A note about a covered wine is its writer's alone.
  for (const page of [adaPage, first.page, second.page]) await expect(page.getByText("This tasting has started.")).toBeVisible({ timeout: 3 * MINUTE });
  const pours = (JSON.parse(await read(adaPage, event)) as { body: { wines: { pourId: string }[] } }).body.wines, notes = `view=notes&eventId=${eventId}&pourId=${pours[0].pourId}`;
  const words = { first: `Tart cherry and smoke ${tag}`, second: `Soft, like an old chair ${tag}` };
  await press(first.page, button(first.page, "Notes about wine 1"));
  await press(first.page, button(first.page, "Write a note: wine 1"));
  const form = (page: Page) => page.getByRole("form", { name: "Write a note about wine 1" }), noteOf = (page: Page, text: string) => page.getByRole("listitem").filter({ hasText: text }).last();
  /** The line "Your note is saved." can go again when the page reads the tasting anew, so this looks for the note itself. */
  const saveNote = async (page: Page, text: string) => {
    await press(page, button(form(page), "Save the note"));
    await expect(form(page)).toHaveCount(0);
    await expect(noteOf(page, text)).toContainText("Your note");
  };
  await form(first.page).getByLabel("Your stars").press("End");
  await form(first.page).getByLabel("What do you think?").fill(words.first);
  await expectSoundWith(first.page, button(form(first.page), "Save the note"), "writing a note");
  await saveNote(first.page, words.first);
  expect(await read(first.page, notes)).toContain(words.first);
  for (const page of [adaPage, second.page]) expect(await read(page, notes)).not.toContain(words.first);

  // Ada shows the first wine, and everybody at the table reads what it was and what the others thought.
  await sayYes(adaPage, "Show this wine: wine 1", "Show it");
  await expect(adaPage.getByText(/is shown now\.$/)).toBeVisible();
  await second.page.reload();
  await expect(link(second.page, `${producer}, ${one}, 2019`)).toBeVisible();
  await press(second.page, button(second.page, "Notes about wine 1"));
  await expect(noteOf(second.page, words.first)).toContainText(first.who.name);
  await expect(noteOf(second.page, words.first).getByRole("img", { name: "5 of 5 stars" })).toBeVisible();
  await press(second.page, button(second.page, "Write a note: wine 1"));
  await form(second.page).getByLabel("What do you think?").fill(words.second);
  await saveNote(second.page, words.second);
  for (const page of [adaPage, first.page]) {
    await page.reload();
    await press(page, button(page, "Notes about wine 1"));
    await expect(noteOf(page, words.second)).toContainText(second.who.name);
    await expect(noteOf(page, words.first)).toBeVisible();
  }
  await expectSoundWith(first.page, noteOf(first.page, words.second), "the notes of everybody");
  // The second wine is still covered, and a visitor gets no note.
  for (const page of [first.page, second.page, visitor]) expect(await read(page, event)).not.toContain(two);
  expect(await refusalOf(visitor, notes)).toBe("SETUP_AUTH_REQUIRED");

  // Who leaves the club keeps their own words and reads nobody else's.
  await press(second.page, second.page.getByRole("link", { name: club }));
  await sayYes(second.page, "Leave the club", "Leave");
  await expect(second.page.getByText("You left the club.")).toBeVisible();
  const own = await read(second.page, notes);
  expect([own.includes(words.second), own.includes(words.first)]).toEqual([true, false]);
  expect(await read(second.page, event)).not.toContain(address);
  expect(await refusalOf(second.page, guests)).toBe("EVENTS_NOT_GUEST");

  // Ada closes the club, so that no run leaves an open one. Nobody can show the second wine any more, so everybody in it reads what it was.
  await press(adaPage, adaPage.getByRole("link", { name: club }));
  await press(adaPage, button(adaPage, "Close the club"));
  await press(adaPage, button(adaPage, "Close it for good"));
  await expect(adaPage.getByText("The club is closed.", { exact: true })).toBeVisible();
  expect(await read(first.page, event)).toContain(two);
  expect(await read(first.page, notes)).toContain(words.second);
  // Notes are for who had a seat: who gives theirs back afterwards keeps their own words alone.
  expect(await sayAnyway(first.page, eventId, false)).toEqual([200, undefined]);
  const kept = await read(first.page, notes);
  expect([kept.includes(words.first), kept.includes(words.second)]).toEqual([true, false]);
});
