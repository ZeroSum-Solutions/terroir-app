import type { Page } from "@playwright/test";
import { assertNoSeriousA11yViolations } from "./a11y";
import { newcomer, sheetSays, signIn, signUp } from "./newcomer";
import { test } from "./open-market";
import { expectSoundPage } from "./sound-page";
import { expect } from "./two-people";

/** The Market lane's journeys. It adds to this file; `pnpm verify:phase e2e/pilot-market.test.ts` runs it. */
test("a visitor can open the market and one listing", async ({ page }) => {
  await expectSoundPage(page, "/pilot/market", "Market");
  await expectSoundPage(page, "/pilot/market/listing?id=listing-1", "Listing");
});

const originOf = (page: Page) => ({ origin: new URL(page.url()).origin });
const idIn = (page: Page) => new URL(page.url()).searchParams.get("id") as string;
const accountOf = async (page: Page) => (await (await page.request.get("/api/pilot/people?view=me")).json() as { accountId: string }).accountId;

type Cellar = { actorUserId: string; scope: { tenantId: string } };
/** Sends one command to the member's own collection, which joining gave them. */
async function collect(page: Page, command: object): Promise<Record<string, unknown>> {
  const { actorUserId, scope } = await (await page.request.get("/api/pilot/collection?view=recovery-access")).json() as Cellar;
  const sent = await page.request.post("/api/pilot/collection", { headers: originOf(page), data: {
    version: 1, actorUserId, scope, operationKey: crypto.randomUUID(), command: { version: 1, ...command },
  } });
  expect(sent.status(), await sent.text()).toBe(200);
  return (await sent.json() as { receipt: Record<string, unknown> }).receipt;
}
async function wines(page: Page, command: object): Promise<Record<string, unknown>> {
  const sent = await page.request.post("/api/pilot/wines", { headers: originOf(page), data: { version: 1, accountId: await accountOf(page), operationKey: crypto.randomUUID(), command } });
  expect(sent.status(), await sent.text()).toBe(200);
  return (await sent.json() as { result: Record<string, unknown> }).result;
}
/** Writes down, or corrects, what the owner says about a bottle's past. Gives the id of that line. */
async function tell(page: Page, command: object, words: string): Promise<string> {
  const claim = { kind: "bought", when: "2021-05", source: "paper", confidence: "sure", words };
  const sent = await page.request.post("/api/pilot/bottles", { headers: originOf(page), data: { version: 1, accountId: await accountOf(page), operationKey: crypto.randomUUID(), command: { ...command, claim } } });
  expect(sent.status(), await sent.text()).toBe(200);
  return (await sent.json() as { entryId: string }).entryId;
}
/** One command to the market, past the screens: what it answers. */
async function market(page: Page, command: object): Promise<{ status: number; body: Record<string, string> }> {
  const sent = await page.request.post("/api/pilot/market", { headers: originOf(page), data: { version: 1, accountId: await accountOf(page), operationKey: crypto.randomUUID(), command } });
  return { status: sent.status(), body: await sent.json() as Record<string, string> };
}

const PLACE = "Kitchen shelf", SOURCE = "Read off the label at home";
const SAID = { sourceRef: SOURCE, consent: true, consentVersion: "collection-v1" };
/** Two bottles of an invented wine that has its page, in one place. */
async function stock(page: Page, producer: string, name: string): Promise<string[]> {
  const { packageId } = await collect(page, { kind: "identity", producerName: producer, wineName: name, vintageKind: "year", vintageYear: 2019, volumeMl: 750, rights: "owner-created", ...SAID });
  const { locationId } = await collect(page, { kind: "location", name: PLACE, parentLocationId: null, locationKind: "personal_cellar" });
  const { bottleIds } = await collect(page, { kind: "add", packageId, packageCount: 2, locationId, ...SAID });
  const { wine } = await wines(page, { kind: "add_wine", wine: { producer, name, style: "red", country: "France", region: null, grapes: ["Gamay"] }, vintage: 2019, notThese: [] }) as { wine: { wineId: string } };
  const { scope } = await (await page.request.get("/api/pilot/collection?view=recovery-access")).json() as Cellar;
  await wines(page, { kind: "link", owner: { tenantId: scope.tenantId, venueId: null }, packageId, wineId: wine.wineId });
  return bottleIds as string[];
}
/** The member's stock as their collection gives it: a listing must leave every bottle and its version alone. */
const stockOf = async (page: Page) => JSON.stringify((await (await page.request.get("/api/pilot/collection")).json() as { bottles: { id: string }[] }).bottles.sort((one, other) => one.id.localeCompare(other.id)));

/** What the Inbox tells somebody about one listing, the newest first. */
async function toldOf(page: Page, listingId: string): Promise<string[]> {
  const list = await (await page.request.get("/api/pilot/inbox?view=notices")).json() as { rows: { kind: string; by: unknown; opensId: string | null }[] };
  return list.rows.filter(({ opensId }) => opensId === listingId).map(({ kind, by }) => (by === null ? kind : `${kind} by somebody`));
}

/** A page takes no press for a moment after what is around it changed. */
async function press(page: Page, name: string, role: "button" | "link" = "button"): Promise<void> {
  const button = page.getByRole(role, { name, exact: role === "button" });
  await expect(button).toBeEnabled();
  await page.waitForTimeout(500);
  await button.click();
}
/** Every field on the page, by its label, or by what it is where it has none. A card, an account or an address to send to would be one more. */
const fieldsOn = (page: Page) => page.locator("input, select, textarea, iframe, [contenteditable], [role=textbox], [role=combobox], [role=spinbutton]").evaluateAll((all) => (all as HTMLInputElement[]).map((one) => one.labels?.[0]?.textContent?.trim() ?? `${one.localName} ${one.name}`));
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

/**
 * From a bottle in one collection to a sale that two people finish themselves, and the bottle out of that collection. Then a listing
 * whose bottle is opened, and a block. Each run leaves two invented members, one wine page, two bottles, two listings and a chat.
 */
test("a member lists a bottle, another asks and offers, and the yes leaves the rest to the two of them", async ({ openSession }) => {
  test.setTimeout(300_000);
  const ada = newcomer("Ada Example"), bea = newcomer("Bea Example"), seller = await openSession(), buyer = await openSession();
  const producer = `Domaine Exemple ${ada.handle.slice(-8)}`, name = "Cuvée Partagée";
  for (const [page, person] of [[seller, ada], [buyer, bea]] as const) {
    await page.setViewportSize({ width: 390, height: 844 });
    await signUp(page, person);
    await signIn(page, person);
  }
  const bottles = await stock(seller, producer, name), untouched = await stockOf(seller);

  // The seller chooses a bottle and lists it.
  await seller.goto("/pilot/market");
  await seller.getByRole("link", { name: "List one of your bottles", exact: true }).click();
  await expect(seller.getByRole("heading", { level: 1, name: "List a bottle", exact: true })).toBeVisible();
  const choices = seller.getByRole("list", { name: "Your sealed bottles" }).getByRole("link");
  await expect(choices).toHaveCount(2);
  await assertNoSeriousA11yViolations(seller, "the choice of a bottle");
  await fits(seller);
  const listed = new URL(await choices.first().getAttribute("href") as string, seller.url()).searchParams.get("bottle") as string, kept = bottles.find((id) => id !== listed) as string;
  expect(bottles).toContain(listed);
  const bought = await tell(seller, { kind: "add_claim", bottleId: listed }, "Six bottles from the grower.");
  await choices.first().click();
  await seller.getByLabel("Amount", { exact: true }).fill("180");
  await seller.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await seller.getByLabel("Your note", { exact: true }).fill("Bought on release.");
  // Of its history they show what they wrote down themselves. None of it is ticked for them.
  const lines = seller.getByRole("group", { name: "What you show of its history", exact: true }).getByRole("checkbox"), ofPurchase = lines.and(seller.getByRole("checkbox", { name: /^Bought/ }));
  await expect(lines).toHaveCount(2);
  for (const line of await lines.all()) await expect(line).not.toBeChecked();
  await seller.waitForTimeout(500);
  await ofPurchase.check();
  await expect(seller.getByText("It shows what you ticked of its history.", { exact: false })).toBeVisible();
  expect(await fieldsOn(seller)).toEqual(["Amount", "Currency", "Your note", expect.stringMatching(/Bought$/), expect.stringMatching(/Added to the seller’s collection$/)]);
  await expect(seller.getByText("Six bottles from the grower.", { exact: true })).toBeVisible();
  await assertNoSeriousA11yViolations(seller, "the form for a listing");
  await fits(seller);
  await press(seller, "List this bottle");
  await expect(seller.getByRole("heading", { name: "Your bottle is listed", exact: true })).toBeVisible();
  await seller.getByRole("link", { name: "See the listing", exact: true }).click();
  await seller.waitForURL(({ pathname }) => pathname === "/pilot/market/listing");
  const listingId = idIn(seller), address = `/pilot/market/listing?id=${listingId}`;

  // Another member finds it among everyone's, and gets nothing of the bottle's own record but the line that was ticked.
  await expectSoundPage(buyer, "/pilot/market", "Market");
  await buyer.setViewportSize({ width: 390, height: 844 });
  await buyer.getByRole("listitem").filter({ hasText: producer }).getByRole("link").click();
  await buyer.waitForURL(({ pathname }) => pathname === "/pilot/market/listing");
  await expect(buyer.getByText("EUR 180.00", { exact: true })).toBeVisible();
  await expect(buyer.getByText("Bought on release.", { exact: true })).toBeVisible();
  await expect(buyer.getByText("Six bottles from the grower.", { exact: true })).toBeVisible();
  await expect(buyer.getByText("Added to the seller’s collection", { exact: true })).toHaveCount(0);
  const read = await buyer.request.get(`/api/pilot/market?view=listing&id=${listingId}`), sent = await read.text();
  expect(read.status()).toBe(200);
  for (const secret of [listed, bought, PLACE, SOURCE]) expect(sent).not.toContain(secret);

  // What the seller corrects later reaches nobody until they tick it and save.
  await tell(seller, { kind: "correct_claim", bottleId: listed, entryId: bought }, "Three bottles from the grower.");
  await buyer.reload();
  await expect(buyer.getByText("Six bottles from the grower.", { exact: true })).toBeVisible();
  await press(seller, "Change it");
  await expect(seller.getByText("A line that is ticked has been corrected or taken back since", { exact: false })).toBeVisible();
  await expect(ofPurchase).not.toBeChecked();
  await press(seller, "Leave it out");
  await seller.waitForTimeout(500);
  await ofPurchase.check();
  await assertNoSeriousA11yViolations(seller, "the form for a change");
  await fits(seller);
  await press(seller, "Save");
  await expect(seller.getByText(/^Saved\. /)).toBeVisible();
  await buyer.reload();
  await expect(buyer.getByText("Three bottles from the grower.", { exact: true })).toBeVisible();
  await expect(buyer.getByText("Six bottles from the grower.", { exact: true })).toHaveCount(0);

  // The way to the wine opens the vintage that is listed.
  await buyer.getByRole("link", { name: "See the wine’s page", exact: true }).click();
  await buyer.waitForURL(({ pathname }) => pathname === "/pilot/wines");
  await expect(buyer.getByRole("heading", { level: 1 })).toContainText(name);
  await expect(buyer.locator('[aria-current="true"]').filter({ hasText: /^2019$/ })).toBeVisible();
  await buyer.goto(`/pilot/market/listing?id=${listingId}`);

  // They ask, and offer.
  await buyer.getByRole("textbox", { name: "Ask the seller", exact: true }).fill("How did you keep it?");
  expect(await fieldsOn(buyer)).toEqual(["Ask the seller"]);
  await press(buyer, "Send");
  await expect(buyer.getByRole("heading", { name: "Your question", exact: true })).toBeVisible();
  await expect(buyer.getByText("You haven’t made one.", { exact: true })).toBeVisible();
  expect(await fieldsOn(buyer)).toEqual([]);
  await press(buyer, "Make an offer");
  await buyer.getByLabel("Amount", { exact: true }).fill("150");
  expect(await fieldsOn(buyer)).toEqual(["Amount"]);
  await assertNoSeriousA11yViolations(buyer, "the form for an offer");
  await fits(buyer);
  await press(buyer, "Send offer");
  await expect(buyer.getByText(/^Sent\. You offered EUR 150\.00 /)).toBeVisible();
  expect(await fieldsOn(buyer)).toEqual([]);

  // The seller hears of both, without a name, and a notice leads to the listing. They read both and say yes.
  expect(await toldOf(seller, listingId)).toEqual(["offer_received", "enquiry_received"]);
  await seller.goto("/pilot/inbox?view=notices");
  await press(seller, "You have an offer for a bottle you’re selling", "link");
  await seller.waitForURL(({ pathname }) => pathname === "/pilot/market/listing");
  expect(idIn(seller)).toBe(listingId);
  await expect(seller.getByText("How did you keep it?", { exact: true })).toBeVisible();
  await expect(seller.getByText("Offers EUR 150.00", { exact: true })).toBeVisible();
  await press(seller, `Accept, ${bea.name}`);
  await sheetSays(seller, "Accept this offer of EUR 150.00?");
  expect(await fieldsOn(seller)).toEqual([]);
  await assertNoSeriousA11yViolations(seller, "the question before a yes");
  await seller.getByRole("dialog").getByRole("button", { name: "Accept", exact: true }).click();
  await expect(seller.getByText("You accepted EUR 150.00.", { exact: true })).toBeVisible();
  const outside = "Settle payment and handover between the two of you, in your chat. Terroir takes no part in either.";
  await buyer.goto(`/pilot/market/listing?id=${listingId}`);
  await expect(buyer.getByText("The seller accepted your offer of EUR 150.00.", { exact: true })).toBeVisible();
  expect(await toldOf(buyer, listingId)).toEqual(["offer_accepted"]);
  for (const page of [seller, buyer]) {
    await expect(page.getByText("The seller handles the sale.", { exact: false })).toBeVisible();
    await expect(page.getByText(outside, { exact: true })).toBeVisible();
    await expect(page.getByText("finish the sale outside Terroir", { exact: false }).first()).toBeVisible();
    await expectSoundPage(page, address, "Listing");
    await page.setViewportSize({ width: 390, height: 844 });
    // The page was opened anew, and this comes after its rows.
    await expect(page.getByText(outside, { exact: true })).toBeVisible();
    expect(await fieldsOn(page), "nothing to pay with, and nowhere to send it").toEqual([]);
    await expect(page.getByRole("link").or(page.getByRole("button")).filter({ hasText: /\b(pay|card|checkout|ship|deliver|address)/i })).toHaveCount(0);
  }
  // The yes opened a chat for the two.
  await buyer.getByRole("link", { name: "Open the chat", exact: true }).click();
  await buyer.waitForURL(({ pathname }) => pathname === "/pilot/inbox/chat");
  await expect(buyer.getByText(ada.name).first()).toBeVisible();
  await expect(buyer.getByRole("textbox", { name: `Your message to ${ada.name}`, exact: true })).toBeVisible();
  expect(await fieldsOn(buyer)).toEqual([`Your message to ${ada.name}`]);
  // All of this left the stock as it was, and so does the end of the sale. The seller takes the bottle out on its own page.
  await press(seller, "The sale is done");
  await sheetSays(seller, "Is the sale done?");
  expect(await fieldsOn(seller)).toEqual([]);
  await seller.getByRole("dialog").getByRole("button", { name: "The sale is done", exact: true }).click();
  await expect(seller.getByText("You said that the sale is done.", { exact: true })).toBeVisible();
  await expect(seller.getByText("Ending the listing took nothing out of your collection.", { exact: false })).toBeVisible();
  await buyer.goto(`/pilot/market/listing?id=${listingId}`);
  await expect(buyer.getByText("The seller accepted your offer of EUR 150.00, and says that the sale is done.", { exact: true })).toBeVisible();
  for (const page of [seller, buyer]) expect(await fieldsOn(page)).toEqual([]);
  await assertNoSeriousA11yViolations(seller, "a listing after its sale");
  await fits(seller);
  expect(await stockOf(seller)).toBe(untouched);
  await seller.getByRole("link", { name: "See the bottle’s page", exact: true }).click();
  await seller.waitForURL(({ pathname }) => pathname === "/pilot/bottles");
  expect(idIn(seller)).toBe(listed);
  await press(seller, "Take it out");
  await seller.getByRole("combobox", { name: /^Why it leaves/ }).selectOption({ label: "Sold" });
  await press(seller, "Take it out");
  await expect(seller.getByText("Taken out of your collection.", { exact: true })).toBeVisible();
  const left = JSON.parse(await stockOf(seller)) as { id: string }[];
  expect(left.map(({ id }) => id)).toEqual([kept]);

  // The other bottle, listed and then opened: the listing says so and takes no more offers.
  // The wine as the form names it: the one that both bottles are linked to.
  const { wineId, editionId } = (JSON.parse(sent) as { body: { wine: { wineId: string; editionId: string | null } } }).body.wine;
  const second = await market(seller, { kind: "create_listing", bottleId: kept, wine: { wineId, editionId }, price: null, note: null, historyIds: [] });
  expect(second.status).toBe(200);
  const asked = await market(buyer, { kind: "enquire", listingId: second.body.listingId, words: "Is it still there?" });
  expect(asked.status).toBe(200);
  const offer = { kind: "make_offer", enquiryId: asked.body.enquiryId, seenVersion: 1, price: { amountMinor: "9000", currency: "EUR" }, terms: "market-terms-test-1" };
  expect((await market(buyer, offer)).status).toBe(200);
  await seller.goto(`/pilot/bottles?id=${kept}`);
  await press(seller, "Open it");
  await expect(seller.getByRole("heading", { level: 2, name: "Open this bottle", exact: true })).toBeVisible();
  await press(seller, "Open it");
  await expect(seller.getByText("Opened.", { exact: true })).toBeVisible();
  expect([await toldOf(seller, second.body.listingId), await toldOf(buyer, second.body.listingId)]).toEqual([["listing_flagged", "offer_received", "enquiry_received"], ["offer_closed"]]);
  const late = await market(buyer, offer);
  expect([late.status, late.body.code]).toEqual([409, "MARKET_NOT_NOW"]);
  await buyer.goto(`/pilot/market/listing?id=${second.body.listingId}`);
  await expect(buyer.getByText("The bottle was opened or taken out of the seller’s collection, so this is off show.", { exact: true })).toBeVisible();
  await expect(buyer.getByRole("button", { name: /offer$/ })).toHaveCount(0);

  // A block works at once, also after a sale.
  const { memberId } = await (await buyer.request.get("/api/pilot/people?view=me")).json().then((me: { profile: { memberId: string } }) => me.profile);
  const block = await seller.request.post("/api/pilot/safety", { headers: originOf(seller), data: { version: 1, accountId: await accountOf(seller), operationKey: crypto.randomUUID(), command: { kind: "block", memberId } } });
  expect(block.status(), await block.text()).toBe(200);
  const gone = await buyer.request.get(`/api/pilot/market?view=listing&id=${listingId}`);
  expect([gone.status(), (await gone.json() as { code: string }).code]).toEqual([404, "MARKET_NOT_FOUND"]);
  await buyer.goto(`/pilot/market/listing?id=${listingId}`);
  await expect(buyer.getByRole("link", { name: "See all listings", exact: true })).toBeVisible();
  await expect(buyer.getByText(producer)).toHaveCount(0);
});
