// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { MARKET_TERMS } from "@/domains/pilot/market/port";
import { cleanup, click } from "@/test/render";

import { eur, openAsked, terms } from "./listing-test-helpers";
import { alertOf, back, bea, dialog, holdAccount, later, leave, named, onScreens, press, primaries, refusal, run, sam, section, settle, terrasses, uuid, type Server } from "./market-test-helpers";

const mine = (page: Element) => section(page, "Your offer");
const theirs = (page: Element) => section(page, "Questions about it");

onScreens();

describe("what happens after a yes", () => {
  const agreed = async ({ server: { world }, offerId }: { server: Server; offerId: string }) => run(world, sam, { kind: "accept_offer", offerId, terms });
  const TOLD = "Terroir takes no part in either.";

  it("tells the buyer to settle the rest in the chat, and to add the bottle to their collection themselves", async () => {
    const { page } = await openAsked({ offer: eur("15000"), prepare: agreed });
    expect(mine(page).textContent).toContain(TOLD);
    expect(mine(page).textContent).toContain("add it to your collection yourself");
    expect(mine(page).textContent).not.toContain("Your listing");
    expect(named(page, "Open the chat")).toBeDefined();
  });

  it("tells the seller where to say that it's done, and that the bottle stays in their collection until they take it out", async () => {
    const { page } = await openAsked({ reader: sam, offer: eur("15000"), prepare: agreed });
    expect(theirs(page).textContent).toContain(TOLD);
    expect(theirs(page).textContent).toContain("say so at “Your listing”. If it falls through, show the listing again there, or take it down.");
    expect(theirs(page).textContent).toContain("The bottle stays in your collection until you take it out. Do that after you’ve said that the sale is done.");
    expect(section(page, "Your listing")).toBeDefined();
  });

  it.each([[bea, "Ask the seller before you go on."], [sam, "Tell the buyer."]])("warns both sides when the bottle was opened after the yes (%#)", async (reader, words) => {
    const { page } = await openAsked({ reader, offer: eur("15000"), prepare: async (context) => { await agreed(context); await context.server.world.useBottle(context.bottleId); } });
    expect(page.textContent).toContain(words);
    // It can't be shown again, and it doesn't stay.
    expect(page.textContent).not.toContain("show the listing again there");
    expect(page.textContent).not.toContain("The bottle stays in your collection");
    if (reader === sam) expect(page.textContent).toContain("If it falls through, take the listing down there.");
  });

  it.each([[bea, "Read the listing again, and ask the seller before you go on."], [sam, "Tell the buyer."]])("warns both sides when the year was corrected after the yes (%#)", async (reader, words) => {
    const right = { ...terrasses, editionId: uuid(702), vintage: 2003 };
    const { page, server, listingId } = await openAsked({ reader, offer: eur("15000"), prepare: async ({ server: { world }, offerId, bottleId }) => {
      await run(world, sam, { kind: "accept_offer", offerId, terms });
      await world.correctYear(bottleId, right);
    } });
    expect(page.textContent).toContain("2003");
    expect(page.textContent).toContain(`corrected the year of this wine after you agreed. ${words}`);
    await run(server.world, sam, { kind: "end_listing", listingId, outcome: "finished" });
    await back();
    expect(page.textContent).not.toContain("corrected the year");
  });

  it("says nothing about settling, and warns of nothing, once the sale is done", async () => {
    for (const reader of [bea, sam]) {
      const { page } = await openAsked({ reader, offer: eur("15000"), prepare: async (context) => {
        await agreed(context);
        await context.server.world.useBottle(context.bottleId);
        await run(context.server.world, sam, { kind: "end_listing", listingId: context.listingId, outcome: "finished" });
      } });
      // The seller has nothing left to do, so there is no empty list either.
      expect(page.textContent!.includes("What happens now")).toBe(reader === bea);
      expect(page.textContent).not.toContain(TOLD);
      expect(page.textContent).not.toContain("before you go on");
      expect(page.textContent).not.toContain("Tell the buyer");
      await cleanup();
      window.dispatchEvent(new Event("terroir:session-changed"));
    }
  });

  it("tells the seller after the sale that the bottle wasn't taken out, in words that stay true once they did that", async () => {
    const { page, server, bottleId } = await openAsked({ reader: sam, offer: eur("15000"), prepare: async (context) => {
      await agreed(context);
      await run(context.server.world, sam, { kind: "end_listing", listingId: context.listingId, outcome: "finished" });
    } });
    for (const isOut of [false, true]) {
      if (isOut) { await server.world.useBottle(bottleId); await back(); }
      expect(theirs(page).textContent).toContain("If the bottle is still there and sealed, you can take it out on its page.");
      expect(page.textContent).not.toContain("The bottle stays in your collection");
    }
  });

  it.each([["Show it again", "The offer of EUR 150.00 is closed."], ["The sale is done", "You accepted EUR 150.00."]])("ends for the seller as soon as they press “%s” and say yes", async (step, words) => {
    const { page } = await openAsked({ reader: sam, offer: eur("15000"), prepare: agreed });
    expect(theirs(page).textContent).toContain(TOLD);
    await press(section(page, "Your listing"), step);
    await click([...dialog().querySelectorAll("button")].at(-1)!);
    await settle();
    expect(theirs(page).textContent).toContain(words);
    expect(theirs(page).textContent).not.toContain(TOLD);
  });

  it("isn't said about an offer that has no yes", async () => {
    const { page } = await openAsked({ offer: eur("15000") });
    expect(page.textContent).not.toContain("What happens now");
  });
});

describe("the seller's answer to an offer", () => {
  it("accepts one after a second yes with the terms, and closes the others", async () => {
    const carl = uuid(3);
    let other = "";
    const { page, server, offerId } = await openAsked({ reader: sam, offer: eur("15000"), prepare: async ({ server: { world }, listingId }) => {
      await world.addMember("Carl Sample", carl);
      other = (await run(world, carl, { kind: "enquire", listingId, words: "Still there?" })).enquiryId;
      await run(world, carl, { kind: "make_offer", enquiryId: other, seenVersion: 1, price: eur("14000"), terms });
    } });
    const rowOf = (name: string) => [...theirs(page).querySelectorAll("li")].find(({ textContent }) => textContent!.includes(name))!;
    expect(rowOf("Bea Sample").textContent).toContain("Offers EUR 150.00");
    expect(named(rowOf("Bea Sample"), "Accept").getAttribute("aria-label")).toBe("Accept, Bea Sample");
    await press(rowOf("Bea Sample"), "Accept");
    expect(server.sent).toEqual([]);
    expect(dialog().textContent).toContain("Accept this offer of EUR 150.00?");
    // The name is set apart, so one that is written from the right moves none of the words.
    expect(dialog().textContent).toContain("From \u2068Bea Sample\u2069.");
    expect(dialog().textContent).toContain("Nobody else can make an offer then, and the other offers are closed. A chat with this buyer opens.");
    expect(dialog().textContent).toContain(`You agree to this: ${MARKET_TERMS.words}`);
    await press(dialog(), "Accept");
    expect(server.sent.map(({ command }) => command)).toEqual([{ kind: "accept_offer", offerId, terms }]);
    expect(rowOf("Bea Sample").textContent).toContain("You accepted EUR 150.00.");
    expect(named(rowOf("Bea Sample"), "Open the chat")).toBeDefined();
    expect(document.activeElement).toBe(rowOf("Bea Sample"));
    expect(rowOf("Carl Sample").textContent).toContain("The offer of EUR 140.00 is closed.");
    expect(page.textContent).toContain("You accepted an offer, so nobody else can make one now.");
    expect(named(page, "Accept")).toBeUndefined();
    expect(primaries(page)).toEqual(["The sale is done"]);
  });

  it("leads to one's own listings when the listing can't be opened any more after an answer", async () => {
    const { page, server, listingId } = await openAsked({ reader: sam, offer: eur("15000") });
    await press(page, "Accept");
    await press(dialog(), "Accept");
    await server.world.hide("listing", listingId);
    await back();
    expect(page.textContent).toContain("Your listings show what became of it.");
  });

  it("declines one after a second yes", async () => {
    const { page, latest } = await openAsked({ reader: sam, offer: eur("15000") });
    await press(page, "Decline");
    expect(dialog().textContent).toContain("They see that at their question, and can make another offer while your listing is on show.");
    await press(dialog(), "Decline");
    expect((await latest())?.state).toBe("declined");
    expect(theirs(page).textContent).toContain("You declined EUR 150.00.");
    expect(named(page, "Decline")).toBeUndefined();
  });

  it("reads the offers again when one was taken back in the meantime", async () => {
    const { page, server, offerId } = await openAsked({ reader: sam, offer: eur("15000") });
    await press(page, "Accept");
    await run(server.world, bea, { kind: "withdraw_offer", offerId });
    await press(dialog(), "Accept");
    expect(alertOf(theirs(page))).toBeTruthy();
    expect(theirs(page).textContent).toContain("Took back an offer of EUR 150.00.");
    expect(named(page, "Accept")).toBeUndefined();
    // The next offer has nothing to do with that no.
    const rows = await server.world.reader(bea).read({ view: "enquiries", side: "buying" });
    await run(server.world, bea, { kind: "make_offer", enquiryId: rows.ok ? rows.value.rows[0].enquiryId : "", seenVersion: 1, price: eur("16000"), terms });
    await press(page, "Answer in a chat");
    await back();
    expect(theirs(page).textContent).toContain("Offers EUR 160.00");
    expect(alertOf(page)).toBeUndefined();
  });

  it("asks nothing any more when a look at what stands shows another state than the page did", async () => {
    const { page, server, offerId } = await openAsked({ reader: sam, offer: eur("15000") });
    await run(server.world, bea, { kind: "withdraw_offer", offerId });
    await press(page, "Accept");
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(theirs(page).textContent).toContain("Took back an offer of EUR 150.00.");
    expect(document.activeElement).toBe(theirs(page).querySelector("li"));
    expect(server.sent).toEqual([]);
  });

  it("keeps the no in sight beside an offer that has replaced the one that was answered", async () => {
    const { page, server, enquiryId } = await openAsked({ reader: sam, offer: eur("15000") });
    await press(page, "Accept");
    await run(server.world, bea, { kind: "make_offer", enquiryId, seenVersion: 1, price: eur("9000"), terms });
    await press(dialog(), "Accept");
    expect(theirs(page).textContent).toContain("Offers EUR 90.00");
    expect(alertOf(theirs(page))).toBe("That can't be done to this offer any more. Nothing was saved. Look at it again.");
    expect(document.activeElement).toBe(theirs(page).querySelector("[role=alert]"));
  });

  it.each([
    ["blocked the seller", ({ world }: Server) => world.block(bea, sam)], ["hid their name", ({ world }: Server) => world.set(bea, { consent: "withdrawn" })],
  ])("says that nothing was saved when the question went, because the buyer %s", async (_, go) => {
    const { page, server } = await openAsked({ reader: sam, offer: eur("15000") });
    await press(page, "Accept");
    await go(server);
    await press(dialog(), "Accept");
    expect(theirs(page).textContent).toBe("Questions about itThat question can’t be shown any more. Nothing was saved.There are no questions to show.");
    expect(document.activeElement).toBe(theirs(page).querySelector("[role=alert]"));
    await back();
    expect(alertOf(page)).toBeUndefined();
  });

  it.each([false, true])("keeps a no that came while the seller was in another tab, until they have seen it (gone again before the page was back: %s)", async (isShort) => {
    const { page, server } = await openAsked({ reader: sam, offer: eur("15000") });
    await press(page, "Accept");
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(dialog(), "Accept");
    const comeBack = leave();
    await come(refusal("SAFETY_SLOW_DOWN", 429));
    if (isShort) {
      const show = holdAccount();
      await comeBack();
      leave();
      await show(sam);
    }
    await comeBack();
    expect(alertOf(theirs(page))).toContain("Try again later.");
    await back();
    expect(alertOf(page)).toBeUndefined();
  });

  it.each([false, true])("keeps the reason when the server names somebody else, and then the same person after all (in another tab by then: %s)", async (isAway) => {
    const { page, server } = await openAsked({ reader: sam, offer: eur("15000") });
    await press(page, "Accept");
    server.next = [refusal("ACCOUNT_CHANGED")];
    const show = holdAccount();
    await press(dialog(), "Accept");
    const comeBack = isAway ? leave() : async () => {};
    await show(sam);
    await comeBack();
    expect(alertOf(theirs(page))).toBeTruthy();
    await back();
    expect(alertOf(page)).toBeUndefined();
  });

  it("says so when the question went before the no about its offer came", async () => {
    const { page, server } = await openAsked({ reader: sam, offer: eur("15000") });
    await press(page, "Accept");
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(dialog(), "Accept");
    await server.world.set(bea, { consent: "withdrawn" });
    await back();
    expect(theirs(page).querySelector("li")).toBeNull();
    await come(refusal("SAFETY_SLOW_DOWN", 429));
    expect(alertOf(theirs(page))).toBe("That question can’t be shown any more. Nothing was saved.");
  });

  it("says that a question went also when a doubt about another one ends with the same read", async () => {
    const cem = uuid(3);
    const { page, server, offerId } = await openAsked({ reader: sam, offer: eur("15000"), prepare: async ({ server: { world }, listingId }) => {
      await world.addMember("Cem Sample", cem);
      const { enquiryId } = await run(world, cem, { kind: "enquire", listingId, words: "Can I see the cork?" });
      await run(world, cem, { kind: "make_offer", enquiryId, seenVersion: 1, price: eur("16000"), terms });
    } });
    const row = (name: string) => [...theirs(page).querySelectorAll("li")].find(({ textContent }) => textContent!.includes(name))!;
    await press(row("Bea Sample"), "Decline");
    server.next = ["lost"];
    await press(dialog(), "Decline");
    expect(alertOf(row("Bea Sample"))).toContain("We didn’t get a clear answer");
    await press(row("Cem Sample"), "Accept");
    await server.world.set(cem, { consent: "withdrawn" });
    await run(server.world, bea, { kind: "withdraw_offer", offerId });
    await press(dialog(), "Accept");
    expect(alertOf(row("Bea Sample"))).toBeUndefined();
    expect(alertOf(theirs(page))).toBe("That question can’t be shown any more. Nothing was saved.");
  });

  it("says nothing about a first no once the next answer was saved, or while there are more questions", async () => {
    const { page, server, enquiryId, listingId } = await openAsked({ reader: sam, offer: eur("15000") });
    const refuse = async () => {
      await press(page, "Accept");
      await run(server.world, bea, { kind: "make_offer", enquiryId, seenVersion: 1, price: eur("16000"), terms });
      await press(dialog(), "Accept");
      expect(alertOf(theirs(page))).toContain("Nothing was saved.");
    };
    await refuse();
    await press(page, "Accept");
    await press(dialog(), "Accept");
    await server.world.set(bea, { consent: "withdrawn" });
    await press(page, "Take it down");
    expect(theirs(page).querySelector("li")).toBeNull();
    expect(theirs(page).textContent).not.toContain("Nothing was saved.");
    await press(dialog(), "Not now");
    await server.world.set(bea, { consent: "given" });
    await run(server.world, sam, { kind: "reopen_listing", listingId });
    await run(server.world, bea, { kind: "make_offer", enquiryId, seenVersion: 1, price: eur("15000"), terms });
    await back();
    await press(page, "Accept");
    // The row may only have moved to the next page.
    server.next = [refusal("MARKET_OFFER_GONE")];
    server.nextRead = [Response.json({ version: 1, accountId: sam, view: "enquiries", body: { rows: [], next: "7" } })];
    await press(dialog(), "Accept");
    expect(theirs(page).textContent).not.toContain("can’t be shown any more");
  });

  it("keeps the no when the offer had already moved before it came", async () => {
    const { page, server, enquiryId, offerId } = await openAsked({ reader: sam, offer: eur("15000") });
    await press(page, "Accept");
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(dialog(), "Accept");
    await run(server.world, bea, { kind: "withdraw_offer", offerId });
    await back();
    expect(theirs(page).textContent).toContain("Took back an offer of EUR 150.00.");
    await run(server.world, bea, { kind: "make_offer", enquiryId, seenVersion: 1, price: eur("14000"), terms });
    await come(refusal("MARKET_OFFER_GONE"));
    expect(theirs(page).textContent).toContain("Offers EUR 140.00");
    expect(alertOf(theirs(page))).toContain("Nothing was saved.");
  });

  it("doesn't say that nothing was saved when nobody knows", async () => {
    const { page, server } = await openAsked({ reader: sam, offer: eur("15000") });
    await press(page, "Decline");
    await server.world.set(bea, { consent: "withdrawn" });
    server.next = ["lost"];
    await press(dialog(), "Decline");
    expect(alertOf(theirs(page))).toBe("That question can’t be shown any more. We don’t know if your answer was saved.");
  });

  it("keeps the newest answer when a read from before it comes late", async () => {
    const { page, server } = await openAsked({ reader: sam, offer: eur("15000") });
    const { listingId } = (await server.world.reader(sam).read({ view: "mine" }) as { value: { rows: { listingId: string }[] } }).value.rows[0];
    const before = await (await fetch(`/api/pilot/market?view=enquiries&side=selling&listingId=${listingId}`)).text();
    await press(page, "Accept");
    const { answer, come } = later<Response>();
    server.nextRead = [answer];
    await back();
    await press(dialog(), "Accept");
    expect(theirs(page).textContent).toContain("You accepted EUR 150.00.");
    await come(new Response(before));
    expect(theirs(page).textContent).toContain("You accepted EUR 150.00.");
  });

  it("holds the question while the yes is on its way, also when a read shows that it was carried out", async () => {
    const { page, server } = await openAsked({ reader: sam, offer: eur("15000") });
    await press(page, "Accept");
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(dialog(), "Accept");
    const { operationKey, command } = server.sent[0];
    const done = await server.world.reader(sam).run({ version: 1, accountId: sam, operationKey, command });
    await back();
    expect(theirs(page).textContent).toContain("You accepted EUR 150.00.");
    expect(dialog().textContent).toContain("Accept this offer of EUR 150.00?");
    await come(Response.json(done.ok && done.value));
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });

  it("asks nothing about an offer that another one has replaced", async () => {
    const { page, server, enquiryId } = await openAsked({ reader: sam, offer: eur("15000") });
    await press(page, "Accept");
    await run(server.world, bea, { kind: "make_offer", enquiryId, seenVersion: 1, price: eur("9000"), terms });
    await back();
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(theirs(page).textContent).toContain("Offers EUR 90.00");
    expect(server.sent).toEqual([]);
    expect(document.activeElement).toBe(theirs(page).querySelector("li"));
  });

  it("doesn't ask for another listing while the bottle is on show", async () => {
    const { page } = await openAsked({ reader: sam, offer: eur("15000") });
    expect(theirs(page).textContent).not.toContain("on show again");
  });

  it("can only be a no once the days of the listing are over", async () => {
    const { page } = await openAsked({ reader: sam, offer: eur("15000"), prepare: ({ server: { world }, listingId }) => world.expire(listingId) });
    expect(named(page, "Accept")).toBeUndefined();
    expect(named(page, "Decline")).toBeDefined();
    expect(theirs(page).textContent).toContain("You can accept this only once the bottle is on show again.");
  });

  it("asks a suspended seller for no other listing, which they can't make", async () => {
    const { page } = await openAsked({ reader: sam, offer: eur("15000"), prepare: ({ server: { world } }) => world.set(sam, { suspended: true }) });
    expect(named(page, "Accept")).toBeUndefined();
    expect(named(page, "Decline")).toBeDefined();
    expect(theirs(page).textContent).not.toContain("on show again");
  });

  it("says why a seller can't accept whose listing stays on show while they are suspended, and still lets them decline", async () => {
    const { page, latest } = await openAsked({ reader: sam, offer: eur("15000"), prepare: ({ server: { world } }) => world.set(sam, { suspended: "unsigned" }) });
    await press(page, "Accept");
    await press(dialog(), "Accept");
    expect(page.textContent).toContain("Your account is suspended, so you can't do this now.");
    expect(named(page, "See the decision in another tab").getAttribute("href")).toBe("/pilot/safety");
    await press(page, "Decline");
    await press(dialog(), "Decline");
    expect((await latest())?.state).toBe("declined");
  });

  it("offers no answer once the bottle was opened", async () => {
    const { page } = await openAsked({ reader: sam, offer: eur("15000"), prepare: ({ server: { world }, bottleId }) => world.useBottle(bottleId) });
    expect(theirs(page).textContent).toContain("The offer of EUR 150.00 is closed.");
    expect(theirs(page).textContent).not.toContain("on show again");
    expect(named(page, "Accept")).toBeUndefined();
    expect(named(page, "Decline")).toBeUndefined();
  });
});
