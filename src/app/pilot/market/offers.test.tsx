// @vitest-environment happy-dom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { MARKET_TERMS, type Price } from "@/domains/pilot/market/port";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";

import { eur, latestOffer, openAsked, terms } from "./listing-test-helpers";
import { alertOf, back, bea, cutOff, dialog, elsewhere, focused, later, named, onScreens, press, primaries, refusal, run, sam, section, type, uuid, ways, type Server } from "./market-test-helpers";

const mine = (page: Element) => section(page, "Your offer");
const amountOf = (page: Element) => page.querySelector<HTMLInputElement>("[name=amount]")?.value;
/** The seller changes the listing past the screen. */
const change = (server: Server, listingId: string, price: Price | null, seenVersion = 1) => run(server.world, sam, { kind: "change_listing", listingId, seenVersion, price, note: null, historyIds: [] });
/** The offer form, with an amount in it. */
async function write(page: Element, amount: string, button = "Make an offer") {
  await press(page, button);
  await type(page, "amount", amount);
}

onScreens();

describe("making an offer", () => {
  it("sends the amount in the listing's currency, with the terms that stand above the button", async () => {
    const { page, server, enquiryId } = await openAsked();
    expect(mine(page).textContent).toContain("You haven’t made one.");
    await press(page, "Make an offer");
    expect(document.activeElement).toBe(page.querySelector("[name=amount]"));
    expect(page.querySelector("[name=currency]")).toBeNull();
    expect(mine(page).textContent).toContain("EUR, Euro");
    expect(mine(page).textContent).toContain(`You agree to this: ${MARKET_TERMS.words}`);
    await type(page, "amount", "150,5");
    expect(mine(page).textContent).toContain("You offer EUR 150.50.");
    expect(primaries(page)).toEqual(["Send offer"]);
    await press(page, "Send offer");
    expect(server.sent.map(({ command }) => command)).toEqual([{ kind: "make_offer", enquiryId, seenVersion: 1, price: eur("15050"), terms }]);
    expect(mine(page).textContent).toContain("Sent. You offered EUR 150.50 on December 26, 2026. The seller hasn’t answered it yet.");
    expect(document.activeElement?.textContent).toBe("Your offer");
    expect(page.querySelector("form")).toBeNull();
  });

  it("leaves one main button: the chat, or the offer while it is being written", async () => {
    const { page, server, bottleId } = await openAsked({ prepare: async ({ server: { world }, listingId }) => {
      const rows = await world.reader(sam).read({ view: "enquiries", side: "selling", listingId });
      await run(world, sam, { kind: "answer_enquiry", enquiryId: rows.ok ? rows.value.rows[0].enquiryId : "" });
    } });
    expect(primaries(page)).toEqual(["Open the chat"]);
    await press(page, "Make an offer");
    expect(primaries(page)).toEqual(["Send offer"]);
    await press(page, "Cancel");
    expect(primaries(page)).toEqual(["Open the chat"]);
    await press(page, "Make an offer");
    await server.world.useBottle(bottleId);
    await back();
    expect(primaries(page)).toEqual(["Open the chat"]);
  });

  it("asks for the currency when the seller named no price", async () => {
    const { page, server } = await openAsked({ price: null });
    await press(page, "Make an offer");
    await type(page, "amount", "9000");
    await press(page, "Send offer");
    expect(mine(page).textContent).toContain("Choose the currency of your offer.");
    expect(document.activeElement).toBe(page.querySelector("[name=currency]"));
    await type(page, "currency", "JPY");
    await press(page, "Send offer");
    expect(server.sent.map(({ command }) => "price" in command && command.price)).toEqual([{ amountMinor: "9000", currency: "JPY" }]);
  });

  it.each([["", "Write the amount that you offer."], ["0", "Write an amount above zero."], ["1,800.00", "Write the amount in digits only"]])("sends nothing for %j", async (amount, words) => {
    const { page, server } = await openAsked();
    await press(page, "Make an offer");
    await type(page, "amount", amount);
    await press(page, "Send offer");
    expect(mine(page).textContent).toContain(words);
    expect(document.activeElement).toBe(page.querySelector("[name=amount]"));
    expect(server.sent).toEqual([]);
  });

  it("asks before it lets go of an amount, and lets go when the person cancels", async () => {
    const { page } = await openAsked();
    await press(page, "Make an offer");
    await type(page, "amount", "150");
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/market")).toBe(false); });
    await press(page, "Cancel");
    expect(requestWorkspaceNavigation("/pilot/market")).toBe(true);
    expect(document.activeElement?.textContent).toBe("Your offer");
    expect(mine(page).textContent).toContain("You haven’t made one.");
  });

  it("puts a new offer in the place of the one that waits", async () => {
    const { page, server, latest } = await openAsked({ offer: eur("15000") });
    await press(page, "Make another offer");
    expect(mine(page).textContent).toContain("This takes the place of the offer that waits.");
    await type(page, "amount", "160");
    await press(page, "Send offer");
    expect(await latest()).toEqual({ state: "waiting", price: eur("16000") });
    expect(mine(page).textContent).toContain("Sent.");
    await press(page, "Make another offer");
    expect(mine(page).textContent).not.toContain("Sent.");
    await press(page, "Cancel");
    await press(page, "Take it back");
    await press(dialog(), "Take it back");
    await write(page, "170", "Make another offer");
    expect(mine(page).textContent).toContain("For the bottle, as this page shows it.");
    await press(page, "Send offer");
    await press(page, "Take it back");
    server.next = ["lost"];
    await press(dialog(), "Take it back");
    expect(alertOf(mine(page))).toContain("we don’t know if this was saved");
    expect(mine(page).textContent).not.toContain("Sent.");
  });

  it("keeps the form when the same amount as the offer that waits is sent, and gets lost", async () => {
    const { page, server } = await openAsked({ offer: eur("15000") });
    await write(page, "150", "Make another offer");
    server.next = ["lost"];
    await press(page, "Send offer");
    expect(amountOf(page)).toBe("150");
    expect(named(page, "Send again")).toBeDefined();
  });

  it("keeps an amount that isn't the one whose answer got lost", async () => {
    const { page, server, latest } = await openAsked();
    await write(page, "150");
    server.next = ["saved but lost", "lost"];
    server.nextRead = ["lost", "lost"];
    await press(page, "Send offer");
    await type(page, "amount", "160");
    expect(named(page, "Send again")).toBeUndefined();
    await press(page, "Send offer");
    expect(mine(page).textContent).toContain("You offered EUR 150.00");
    expect(amountOf(page)).toBe("160");
    await press(page, "Send again");
    expect((await latest())?.price).toEqual(eur("16000"));
  });

  it("keeps an amount that was typed after the one whose answer got lost, and says nothing of a doubt that is settled", async () => {
    const { page, server } = await openAsked();
    await write(page, "150");
    server.next = ["saved but lost"];
    server.nextRead = ["lost", "lost"];
    await press(page, "Send offer");
    await type(page, "amount", "155");
    await back();
    expect(mine(page).textContent).toContain("You offered EUR 150.00");
    expect(amountOf(page)).toBe("155");
    expect(alertOf(page)).toBeUndefined();
  });

  it("never lets the offer before it stand as the answer to the new one, also when the page can't be read again", async () => {
    // The page can't read when the offer was made, so it says today by its own clock.
    vi.useFakeTimers({ now: Date.parse("2026-12-26T12:00:00Z"), toFake: ["Date"] });
    const { page, server } = await openAsked({ offer: eur("15000"), prepare: ({ server: { world }, offerId }) => run(world, sam, { kind: "decline_offer", offerId }) });
    expect(mine(page).textContent).toContain("The seller declined your offer of EUR 150.00.");
    await press(page, "Make another offer");
    await type(page, "amount", "160");
    server.nextRead = ["lost", "lost"];
    await press(page, "Send offer");
    expect(mine(page).textContent).toContain("Sent. You offered EUR 160.00 on December 26, 2026.");
    expect(mine(page).textContent).not.toContain("declined");
  });

  it("shows a changed listing before the same amount goes out again", async () => {
    const { page, server, listingId, latest } = await openAsked();
    await press(page, "Make an offer");
    await type(page, "amount", "150");
    await run(server.world, sam, { kind: "change_listing", listingId, seenVersion: 1, price: eur("20000"), note: null, historyIds: [] });
    await press(page, "Send offer");
    expect(alertOf(page)).toBeTruthy();
    expect(await latest()).toBeNull();
    expect(page.textContent).toContain("EUR 200.00");
    expect(page.querySelector<HTMLInputElement>("[name=amount]")!.value).toBe("150");
    // The first press only says that the buyer has seen it.
    await press(page, "I’ve looked at it again");
    expect(await latest()).toBeNull();
    expect(server.sent).toHaveLength(1);
    expect(alertOf(page)).toBeUndefined();
    await press(page, "Send offer");
    expect(await latest()).toEqual({ state: "waiting", price: eur("15000") });
  });

  it("says so when the listing changes under an open form", async () => {
    const { page, server, listingId } = await openAsked();
    await press(page, "Make an offer");
    await type(page, "amount", "150");
    await run(server.world, sam, { kind: "change_listing", listingId, seenVersion: 1, price: eur("20000"), note: null, historyIds: [] });
    await back();
    expect(mine(page).textContent).toContain("The seller changed this listing after you started.");
    expect(page.querySelector<HTMLInputElement>("[name=amount]")!.value).toBe("150");
    // So the first press after a return to the tab sends nothing on terms that the buyer hasn't looked at.
    expect(named(page, "Send offer")).toBeUndefined();
    await press(page, "I’ve looked at it again");
    expect(server.sent).toEqual([]);
  });

  it("sends a lost offer again only as it was, and on a changed listing only after another look", async () => {
    const { page, server, listingId, latest } = await openAsked();
    await write(page, "150");
    server.next = ["lost"];
    await press(page, "Send offer");
    expect(named(page, "Send again")).toBeDefined();
    server.next = ["lost"];
    await change(server, listingId, eur("20000"));
    await press(page, "Send again");
    expect(mine(page).textContent).toContain("The seller changed this listing after you started.");
    await press(page, "Send again");
    expect(server.sent[2]).toEqual(server.sent[0]);
    expect(await latest()).toBeNull();
    await press(page, "I’ve looked at it again");
    await press(page, "Send offer");
    expect(server.sent.map(({ command }) => "seenVersion" in command && command.seenVersion)).toEqual([1, 1, 1, 2]);
    expect(await latest()).toEqual({ state: "waiting", price: eur("15000") });
  });

  it("empties nothing, and says nothing about it, when no amount or no currency was chosen yet", async () => {
    const first = await openAsked();
    await press(first.page, "Make an offer");
    await change(first.server, first.listingId, { amountMinor: "30000", currency: "JPY" });
    await back();
    expect(mine(first.page).textContent).not.toContain("write your amount again");
    await elsewhere();
    const { page, server, listingId } = await openAsked({ price: null });
    await write(page, "150");
    await change(server, listingId, eur("18000"));
    await back();
    expect(amountOf(page)).toBe("150");
    expect(mine(page).textContent).toContain("You offer EUR 150.00.");
    expect(mine(page).textContent).not.toContain("another currency");
  });

  it("never carries an amount into another currency", async () => {
    const { page, server, listingId } = await openAsked();
    await write(page, "150.505");
    await press(page, "Send offer");
    expect(page.querySelector("[aria-invalid]")).not.toBeNull();
    await change(server, listingId, { amountMinor: "30000", currency: "JPY" });
    await back();
    expect(amountOf(page)).toBe("");
    // What was wrong with it in the currency before is no news.
    expect(page.querySelector("[aria-invalid]")).toBeNull();
    expect(mine(page).textContent).toContain("JPY, Japanese Yen");
    expect(mine(page).textContent).toContain("The seller asks in another currency now, so write your amount again.");
    await press(page, "I’ve looked at it again");
    await press(page, "Send offer");
    expect(server.sent).toEqual([]);
    await type(page, "amount", "25000");
    expect(mine(page).textContent).not.toContain("write your amount again");
    await press(page, "Send offer");
    expect(server.sent.map(({ command }) => "price" in command && command.price)).toEqual([{ amountMinor: "25000", currency: "JPY" }]);
  });

  it.each([
    ["the seller takes the price away", eur("18000"), null, "EUR"],
    ["the seller asks in the currency that was chosen", null, eur("18000"), undefined],
  ])("keeps the amount in its currency when %s", async (_, first, then, chosen) => {
    const { page, server, listingId, latest } = await openAsked({ price: first });
    await write(page, "150");
    if (first === null) await type(page, "currency", "EUR");
    await change(server, listingId, then);
    await back();
    expect(amountOf(page)).toBe("150");
    expect(page.querySelector<HTMLSelectElement>("[name=currency]")?.value).toBe(chosen);
    await press(page, "I’ve looked at it again");
    await press(page, "Send offer");
    expect((await latest())?.price).toEqual(eur("15000"));
  });

  it("takes an offer whose answer got lost as sent once the page shows it, and the same amount after a no as a new one", async () => {
    const { page, server, latest } = await openAsked();
    await write(page, "150");
    server.next = ["saved but lost"];
    await press(page, "Send offer");
    expect(page.querySelector("form")).toBeNull();
    expect(mine(page).textContent).toContain("Sent. You offered EUR 150.00 on December 26, 2026. The seller hasn’t answered it yet.");
    expect(alertOf(page)).toBeUndefined();
    expect(focused()).toBe("Your offer");
    const offerId = await latestOffer(server);
    await run(server.world, sam, { kind: "decline_offer", offerId });
    await back();
    expect(mine(page).textContent).not.toContain("Sent.");
    await write(page, "150", "Make another offer");
    await press(page, "Send offer");
    expect(new Set(server.sent.map(({ operationKey }) => operationKey)).size).toBe(2);
    expect(await latest()).toEqual({ state: "waiting", price: eur("15000") });
  });

  it("says no more than what was offered when a repeated send finds the first one saved and nothing can be read", async () => {
    const { page, server } = await openAsked();
    await write(page, "150");
    server.next = ["saved but lost"];
    server.nextRead = ["lost", "lost"];
    await press(page, "Send offer");
    await run(server.world, sam, { kind: "decline_offer", offerId: await latestOffer(server) });
    server.nextRead = ["lost", "lost"];
    await press(page, "Send again");
    expect(new Set(server.sent.map(({ operationKey }) => operationKey)).size).toBe(1);
    expect(mine(page).textContent).toContain("You offered EUR 150.00.");
    expect(mine(page).textContent).not.toMatch(/hasn’t answered|don’t know/);
    await back();
    expect(mine(page).textContent).toContain("The seller declined your offer of EUR 150.00.");
  });

  it("gives way to the seller's answer once that can be read", async () => {
    const { page, server } = await openAsked();
    await write(page, "150");
    server.nextRead = ["lost", "lost"];
    await press(page, "Send offer");
    expect(mine(page).textContent).toContain("Sent. You offered EUR 150.00");
    await run(server.world, sam, { kind: "decline_offer", offerId: await latestOffer(server) });
    await back();
    expect(mine(page).textContent).toContain("The seller declined your offer of EUR 150.00.");
    expect(mine(page).textContent).not.toContain("Sent.");
  });

  it("is sent also when a read shows it before its answer comes", async () => {
    const { page, server } = await openAsked();
    await write(page, "150");
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(page, "Send offer");
    const { operationKey, command } = server.sent[0];
    const done = await server.world.reader(bea).run({ version: 1, accountId: bea, operationKey, command });
    await back();
    await come(Response.json(done.ok && done.value));
    expect(page.querySelector("form")).toBeNull();
    expect(mine(page).textContent).toContain("Sent. You offered EUR 150.00");
    await run(server.world, sam, { kind: "decline_offer", offerId: await latestOffer(server) });
    await back();
    expect(mine(page).textContent).toContain("The seller declined your offer of EUR 150.00.");
  });

  it("closes the form with words when the listing stops taking offers, and doesn't open it again by itself", async () => {
    const { page, server, listingId } = await openAsked({ prepare: async ({ server: { world }, listingId }) => {
      await world.addMember("Carl Sample", uuid(3));
      const { enquiryId } = await run(world, uuid(3), { kind: "enquire", listingId, words: "Still there?" });
      await run(world, uuid(3), { kind: "make_offer", enquiryId, seenVersion: 1, price: eur("14000"), terms });
    } });
    await write(page, "150");
    await run(server.world, sam, { kind: "accept_offer", offerId: await latestOffer(server), terms });
    await back();
    expect(page.querySelector("form")).toBeNull();
    expect(mine(page).textContent).toContain("This listing takes no offers now, so the form was closed. You haven’t made one.");
    expect(focused()).toBe("Your offer");
    expect(primaries(page)).toEqual([]);
    // What was typed stays until the buyer drops it.
    expect(mine(page).textContent).toContain("What you typed wasn’t saved:Your offer of 150 EUR");
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/market")).toBe(false); });
    await press(page, "Drop what I typed");
    expect(mine(page).textContent).not.toContain("150");
    expect(focused()).toBe("Your offer");
    expect(requestWorkspaceNavigation("/pilot/market")).toBe(true);
    await run(server.world, sam, { kind: "reopen_listing", listingId });
    await back();
    expect(page.querySelector("form")).toBeNull();
    expect(mine(page).textContent).not.toContain("the form was closed");
    expect(named(page, "Make an offer")).toBeDefined();
    // It was said once, and no form is open now.
    await server.world.expire(listingId);
    await back();
    expect(page.textContent).not.toContain("the form was closed");
  });

  it("opens no new form while an offer is on its way, so its answer can't clear what is typed there", async () => {
    const { page, server, listingId } = await openAsked();
    await write(page, "150");
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(page, "Send offer");
    const { operationKey, command } = server.sent[0];
    const done = await server.world.reader(bea).run({ version: 1, accountId: bea, operationKey, command });
    await server.world.expire(listingId);
    server.nextRead = ["lost", null];
    await back();
    expect(page.querySelector("form")).toBeNull();
    await run(server.world, sam, { kind: "change_listing", listingId, seenVersion: 1, price: eur("18000"), note: null, historyIds: [] });
    server.nextRead = ["lost", null];
    await back();
    expect(named(page, "Make an offer") ?? named(page, "Make another offer")).toBeUndefined();
    await come(Response.json(done.ok && done.value));
    expect(named(page, "Make an offer") ?? named(page, "Make another offer")).toBeDefined();
  });

  it("shows what stands once it can be read, and not for ever what an earlier try answered", async () => {
    const { page, server, enquiryId } = await openAsked();
    await write(page, "150");
    const { answer, come } = later<"lost">();
    server.next = [answer];
    await press(page, "Send offer");
    const { operationKey, command } = server.sent[0];
    await server.world.reader(bea).run({ version: 1, accountId: bea, operationKey, command });
    // From another device, in the place of the first.
    await run(server.world, bea, { kind: "make_offer", enquiryId, seenVersion: 1, price: eur("17000"), terms });
    await back();
    server.nextRead = ["lost", "lost", "lost", "lost"];
    await come("lost");
    expect(mine(page).textContent).toContain("You offered EUR 170.00");
    expect(mine(page).textContent).toContain("We don’t know if your offer of EUR 150.00 was saved.");
    await press(page, "Send again");
    expect(mine(page).textContent).toContain("You offered EUR 150.00.");
    await back();
    expect(mine(page).textContent).toContain("You offered EUR 170.00");
    await press(page, "Take it back");
    await press(dialog(), "Take it back");
    expect(mine(page).textContent).toContain("You took back your offer of EUR 170.00.");
  });

  it("keeps what a read showed when the answer to an earlier try comes after it", async () => {
    const { page, server } = await openAsked();
    await write(page, "150");
    const { answer, come } = later<Response>();
    server.next = ["saved but lost", answer];
    server.nextRead = ["lost", "lost"];
    await press(page, "Send offer");
    await press(page, "Send again");
    const { operationKey, command } = server.sent[1];
    const again = await server.world.reader(bea).run({ version: 1, accountId: bea, operationKey, command });
    await run(server.world, sam, { kind: "decline_offer", offerId: await latestOffer(server) });
    await back();
    server.nextRead = ["lost", "lost"];
    await come(Response.json(again.ok && again.value));
    expect(page.querySelector("form")).toBeNull();
    expect(mine(page).textContent).toContain("The seller declined your offer of EUR 150.00.");
    expect(named(page, "Take it back")).toBeUndefined();
  });

  it("says nothing of a doubt when a read showed the offer before its answer got lost, and its form was gone", async () => {
    const { page, server, listingId } = await openAsked();
    await write(page, "150");
    const { answer, come } = later<"lost">();
    server.next = [answer];
    await press(page, "Send offer");
    const { operationKey, command } = server.sent[0];
    await server.world.reader(bea).run({ version: 1, accountId: bea, operationKey, command });
    await server.world.expire(listingId);
    await back();
    server.nextRead = ["lost", "lost"];
    await come("lost");
    expect(mine(page).textContent).toContain("You offered EUR 150.00");
    expect(mine(page).textContent).not.toMatch(/don’t know|What you typed/);
  });

  it("holds no amount once the page shows that it was saved, when the seller closed its form", async () => {
    const { page, server, listingId } = await openAsked();
    await write(page, "150");
    server.next = ["saved but lost"];
    server.nextRead = ["lost", "lost"];
    await press(page, "Send offer");
    await server.world.expire(listingId);
    await back();
    expect(page.querySelector("form")).toBeNull();
    expect(mine(page).textContent).toContain("You offered EUR 150.00");
    expect(mine(page).textContent).not.toMatch(/What you typed|don’t know/);
    expect(requestWorkspaceNavigation("/pilot/market")).toBe(true);
    // Nor does the next form begin with it.
    await change(server, listingId, eur("18000"));
    await back();
    await press(page, "Make another offer");
    expect(amountOf(page)).toBe("");
  });

  it("closes the form of an offer that was saved also when the seller asks in another currency since", async () => {
    const { page, server, listingId } = await openAsked();
    await write(page, "150");
    server.next = ["saved but lost"];
    server.nextRead = ["lost", "lost"];
    await press(page, "Send offer");
    await change(server, listingId, { amountMinor: "30000", currency: "JPY" });
    await back();
    expect(page.querySelector("form")).toBeNull();
    expect(mine(page).textContent).toContain("Your offer of EUR 150.00 is closed");
    await press(page, "Make another offer");
    expect(amountOf(page)).toBe("");
    expect(mine(page).textContent).not.toContain("another currency");
  });

  it("still holds another amount that was typed after the one that was saved, when the seller closed its form", async () => {
    const { page, server, listingId } = await openAsked();
    await write(page, "150");
    server.next = ["saved but lost"];
    server.nextRead = ["lost", "lost"];
    await press(page, "Send offer");
    await type(page, "amount", "155");
    await server.world.expire(listingId);
    await back();
    expect(mine(page).textContent).toContain("You offered EUR 150.00");
    expect(mine(page).textContent).toContain("What you typed wasn’t saved:Your offer of 155 EUR");
  });

  it("gives an amount back when the seller asks in its currency again", async () => {
    const { page, server, listingId, latest } = await openAsked();
    await write(page, "150");
    await change(server, listingId, { amountMinor: "30000", currency: "JPY" });
    await back();
    expect(amountOf(page)).toBe("");
    await change(server, listingId, eur("20000"), 2);
    await back();
    expect(amountOf(page)).toBe("150");
    expect(mine(page).textContent).not.toContain("another currency");
    await press(page, "I’ve looked at it again");
    await press(page, "Send offer");
    expect((await latest())?.price).toEqual(eur("15000"));
  });

  it("reads an amount without a currency in the first one that the seller asks in, and never in another", async () => {
    const { page, server, listingId } = await openAsked({ price: null });
    await write(page, "150");
    await change(server, listingId, eur("18000"));
    await back();
    expect(mine(page).textContent).toContain("You offer EUR 150.00.");
    await change(server, listingId, null, 2);
    await back();
    expect(page.querySelector<HTMLSelectElement>("[name=currency]")?.value).toBe("EUR");
    await change(server, listingId, { amountMinor: "30000", currency: "JPY" }, 3);
    await back();
    expect(amountOf(page)).toBe("");
    expect(mine(page).textContent).toContain("The seller asks in another currency now, so write your amount again.");
    expect(mine(page).textContent).not.toContain("You offer JPY");
  });

  it.each(["cancels", "is stopped by the seller"])("doesn't know whether there is an offer after a lost answer, also when the buyer %s", async (how) => {
    const { page, server, listingId, latest } = await openAsked();
    await write(page, "150");
    server.next = ["saved but lost"];
    server.nextRead = ["lost", "lost"];
    await press(page, "Send offer");
    expect(mine(page).textContent).not.toContain("You haven’t made one.");
    if (how === "cancels") await press(page, "Cancel");
    else {
      await server.world.expire(listingId);
      // The question can't be read, and the listing can.
      server.nextRead = ["lost", null];
      await back();
    }
    expect(page.querySelector("form")).toBeNull();
    expect(mine(page).textContent?.includes("so the form was closed.")).toBe(how !== "cancels");
    expect(mine(page).textContent).toContain("We don’t know if your offer of EUR 150.00 was saved.");
    expect(mine(page).textContent).not.toContain("You haven’t made one.");
    // It outlives the listing too, as long as the question can't be read.
    await server.world.expire(listingId);
    server.nextRead = ["lost", null];
    await back();
    expect(mine(page).textContent).toContain("We don’t know if your offer of EUR 150.00 was saved.");
    await back();
    expect(await latest()).toMatchObject({ state: "waiting" });
    expect(mine(page).textContent).toContain("You offered EUR 150.00");
    expect(mine(page).textContent).not.toContain("We don’t know");
  });

  it("says again that there is no offer once a read has shown that, or the next try was refused", async () => {
    const { page, server } = await openAsked();
    await write(page, "150");
    server.next = ["lost"];
    server.nextRead = ["lost", "lost"];
    await press(page, "Send offer");
    expect(mine(page).textContent).toContain("We don’t know if your offer of EUR 150.00 was saved.");
    server.next = [refusal("MARKET_NOT_NOW")];
    server.nextRead = ["lost", "lost"];
    await press(page, "Send again");
    expect(mine(page).textContent).toContain("You haven’t made one.");
    server.next = ["lost", refusal("MARKET_NOT_NOW")];
    server.nextRead = ["lost", "lost", "lost", "lost"];
    await press(page, "Send offer");
    await type(page, "amount", "160");
    await press(page, "Send offer");
    // The no is about the 160, and the doubt about the 150.
    expect(mine(page).textContent).toContain("We don’t know if your offer of EUR 150.00 was saved.");
    expect(alertOf(mine(page))).toContain("This try was refused");
    await press(page, "Cancel");
    expect(mine(page).textContent).toContain("We don’t know if your offer of EUR 150.00 was saved.");
    await back();
    expect(mine(page).textContent).toContain("You haven’t made one.");
  });

  it("says the no about a changed offer once the page shows that the first was saved", async () => {
    const { page, server } = await openAsked();
    await write(page, "150");
    server.next = ["saved but lost", refusal("MARKET_NOT_NOW")];
    server.nextRead = ["lost", "lost"];
    await press(page, "Send offer");
    await type(page, "amount", "160");
    await press(page, "Send offer");
    expect(mine(page).textContent).toContain("You offered EUR 150.00");
    expect(alertOf(mine(page))).toBe("That can't be done to this listing now. Nothing was saved. Look at it again.");
    expect(amountOf(page)).toBe("160");
  });

  it("settles a doubt about the first of two offers without an answer, and then says why the next one was refused", async () => {
    const { page, server } = await openAsked();
    await write(page, "150");
    server.next = ["saved but lost", "lost"];
    server.nextRead = ["lost", "lost"];
    await press(page, "Send offer");
    await type(page, "amount", "160");
    await press(page, "Send offer");
    // The page shows the 150, and nobody knows about the 160 yet.
    expect(mine(page).textContent).toContain("You offered EUR 150.00");
    expect(alertOf(mine(page))).toContain("We didn’t get a clear answer");
    server.next = [refusal("SAFETY_SLOW_DOWN", 429)];
    await press(page, "Send again");
    expect(alertOf(mine(page))).toContain("Try again later.");
    expect(mine(page).textContent).not.toContain("We don’t know");
    expect(amountOf(page)).toBe("160");
  });

  it("says that the listing changed also while there is a doubt about an earlier offer", async () => {
    const { page, server, listingId } = await openAsked();
    await write(page, "150");
    server.next = ["lost"];
    await press(page, "Send offer");
    await type(page, "amount", "160");
    await change(server, listingId, eur("17000"));
    await press(page, "Send offer");
    expect(alertOf(mine(page))).toContain("we still don’t know if the first one was saved");
    expect(page.querySelector("form")!.textContent).toContain("The seller changed this listing after you started.");
  });

  it("says only that it was sent when a read showed the offer before its answer got lost", async () => {
    const { page, server, enquiryId } = await openAsked();
    await write(page, "150");
    const { answer, come } = later<"lost">();
    server.next = [answer];
    await press(page, "Send offer");
    await run(server.world, bea, { kind: "make_offer", enquiryId, seenVersion: 1, price: eur("15000"), terms });
    await back();
    server.nextRead = ["lost", "lost"];
    await come("lost");
    expect(page.querySelector("form")).toBeNull();
    expect(mine(page).textContent).toContain("Sent. You offered EUR 150.00");
    expect(mine(page).textContent).not.toContain("We don’t know");
  });

  it("stops saying that the form was closed once the buyer goes on", async () => {
    const { page, server, listingId } = await openAsked({ offer: eur("15000") });
    await press(page, "Make another offer");
    await server.world.expire(listingId);
    await back();
    expect(mine(page).textContent).toContain("so the form was closed");
    await press(page, "Take it back");
    await press(dialog(), "Take it back");
    expect(mine(page).textContent).toContain("You took back your offer of EUR 150.00.");
    expect(mine(page).textContent).not.toContain("so the form was closed");
  });

  it("keeps an offer that is being written when the question can't be read any more", async () => {
    const { page, server, enquiryId } = await openAsked();
    await write(page, "160");
    await server.world.hide("listing_enquiry", enquiryId);
    await back();
    expect(section(page, "Your question").textContent).toContain("It can’t be opened now.");
    expect(amountOf(page)).toBe("160");
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/market")).toBe(false); });
    await press(page, "Send offer");
    expect(alertOf(page.querySelector("form")!)).toContain("Nothing was saved.");
    await press(page, "Cancel");
    expect(mine(page)).toBeUndefined();
    expect(document.activeElement).not.toBe(document.body);
    // Later it opens as it was, without a form.
    await server.world.hide("listing_enquiry", enquiryId, false);
    await back();
    expect(page.querySelector("form")).toBeNull();
    expect(named(page, "Make an offer")).toBeDefined();
  });

  it("keeps the amount in sight when the page can't be read any more", async () => {
    const { page, server } = await openAsked();
    await write(page, "160");
    await server.world.set(bea, { ageConfirmed: false });
    await back();
    expect(page.textContent).toContain("This wasn’t saved:Your offer of 160 EUR");
    expect(ways(page)).toEqual(["Open your profile in another tab", "Drop what I typed"]);
    await server.world.set(bea, { ageConfirmed: true });
    await back();
    expect(amountOf(page)).toBe("160");
  });

  it("clears what is wrong with an amount together with it", async () => {
    const { page } = await openAsked();
    await write(page, "0");
    await press(page, "Send offer");
    expect(page.querySelector("[aria-invalid]")).not.toBeNull();
    const connect = cutOff();
    await back();
    await press(page, "Clear what I typed");
    connect();
    await press(page, "Try again");
    expect(amountOf(page)).toBe("");
    expect(page.querySelector("[aria-invalid]")).toBeNull();
    expect(mine(page).textContent).not.toContain("above zero");
  });

  it("is still while it is being sent, and empties on request while the page is hidden", async () => {
    const { page, server } = await openAsked();
    await write(page, "");
    await press(page, "Send offer");
    await type(page, "amount", "150");
    const { answer, come } = later<"lost">();
    server.next = [answer];
    await press(page, "Send offer");
    expect(page.querySelector<HTMLInputElement>("[name=amount]")!.disabled).toBe(true);
    expect(named(page, "Cancel").hasAttribute("disabled")).toBe(true);
    await come("lost");
    const connect = cutOff();
    await back();
    await press(page, "Clear what I typed");
    connect();
    await press(page, "Try again");
    expect(amountOf(page)).toBe("");
    expect(page.querySelector("[aria-invalid=true]")).toBeNull();
  });

  it("offers to load the page again when the terms changed", async () => {
    const { page, server } = await openAsked();
    await press(page, "Make an offer");
    await type(page, "amount", "150");
    server.next = [Response.json({ code: "MARKET_TERMS_CHANGED", message: "The wording changed." }, { status: 409 })];
    await press(page, "Send offer");
    expect(alertOf(page)).toContain("Reload this page");
  });

  it("offers nothing on a listing that takes no offers, and nothing about offers to somebody who made none", async () => {
    const { page } = await openAsked({ prepare: ({ server: { world }, bottleId }) => world.useBottle(bottleId) });
    expect(section(page, "Your question")).toBeDefined();
    expect(mine(page)).toBeUndefined();
    expect(named(page, "Make an offer")).toBeUndefined();
  });
});
