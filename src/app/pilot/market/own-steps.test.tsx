// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { cleanup } from "@/test/render";

import { openListing, terms } from "./listing-test-helpers";
import { agree, alertOf, askAndOffer, back, bea, buttons, dialog, focused, holdAccount, later, named, onScreens, press, refusal, run, sam } from "./market-test-helpers";

const own = (page: Element) => page.querySelector("[aria-labelledby=own]")!;
const ownWords = (page: Element) => own(page).querySelector("[role=status]")?.textContent;
const ownSteps = (page: Element) => buttons(own(page));

onScreens();

describe("the steps of a seller at their own listing", () => {
  it("asks before it takes it down, and does nothing on a no", async () => {
    const { server, bottleId, page, saved } = await openListing();
    await press(page, "Take it down");
    expect(dialog().textContent).toContain("It ends for good, and every offer on it is closed.");
    await press(dialog(), "Not now");
    expect(server.sent).toEqual([]);
    await press(page, "Take it down");
    await press(dialog(), "Take it down");
    expect((await saved())?.own?.outcome).toBe("taken_down");
    expect(page.textContent).toContain("You took this down.");
    expect(document.activeElement?.textContent).toBe("Your listing");
    expect(ownSteps(page)).toEqual([]);
    expect(named(page, "List the bottle again").getAttribute("href")).toBe(`/pilot/market?bottle=${bottleId}`);
    expect(named(page, "See the bottle’s page")).toBeUndefined();
  });

  it("promises nothing about a bottle that is gone, or about days that are over", async () => {
    const gone = await openListing({ prepare: ({ server: { world }, bottleId }) => world.useBottle(bottleId) });
    await press(gone.page, "Take it down");
    expect(dialog().textContent).not.toMatch(/collection|new listing/);
    await press(dialog(), "Take it down");
    expect(named(gone.page, "List the bottle again")).toBeUndefined();
    await cleanup();
    window.dispatchEvent(new Event("terroir:session-changed"));
    const agreed = await openListing({ prepare: agree });
    await press(agreed.page, "Show it again");
    expect(dialog().textContent).toContain("The offer you accepted is closed. Members can see the listing again if its days aren’t over.");
    await press(dialog(), "Not now");
    await press(agreed.page, "Take it down");
    expect(dialog().textContent).toContain("the offer that you accepted is closed, so the sale is off");
    await press(dialog(), "Not now");
    await press(agreed.page, "The sale is done");
    expect(dialog().textContent).toContain("You and the buyer can still read all of it. Others who asked about it still see the listing, without your note.");
  });

  it.each([
    ["", () => null, true, "Nobody can see this now, because you’re suspended."], [" also when an accepted offer hides that", agree, true, "You accepted an offer, so nobody else can make one now."],
    [" also when it stays on show", () => null, "unsigned", "On show until January 25, 2027."],
  ] as const)("promises a suspended seller nothing about listing it again%s", async (_, prepare, suspended, words) => {
    const { page } = await openListing({ prepare: async (context) => { await prepare(context); await context.server.world.set(sam, { suspended }); } });
    expect(ownWords(page)).toBe(words);
    await press(page, "Take it down");
    // What they need, and no word that they can do it.
    expect(dialog().textContent).toContain("The bottle stays in your collection. To sell it here after that, you need a new listing.");
  });

  it("tells a seller whose name is hidden nothing about a buyer who still reads it", async () => {
    const { page } = await openListing({ prepare: async (context) => { await agree(context); await context.server.world.set(sam, { consent: "withdrawn" }); } });
    await press(page, "The sale is done");
    expect(dialog().textContent).toContain("The listing ends for good.");
    expect(dialog().textContent).not.toContain("still read it");
  });

  it("leads to one's own listings when one can't be opened any more after a step", async () => {
    const { page, server, listingId } = await openListing();
    await press(page, "Take it down");
    await server.world.hide("listing", listingId);
    await press(dialog(), "Take it down");
    expect(page.textContent).toBe("We can't find that. It may have been removed.Your listings show what became of it.See your listings");
    expect(named(page, "See your listings").getAttribute("href")).toBe("/pilot/market?show=mine");
  });

  it("asks nothing any more when the listing changed under the question", async () => {
    const { page, server, bottleId } = await openListing();
    await press(page, "Take it down");
    expect(dialog().textContent).toContain("The bottle stays in your collection. To sell it here after that, you need a new listing.");
    await server.world.useBottle(bottleId);
    await back();
    expect(dialog()).toBeNull();
    expect(ownWords(page)).toBe("The bottle was opened or taken out of your collection, so this is off show.");
    expect(focused()).toBe("Your listing");
    expect(server.sent).toEqual([]);
  });

  it("says that a step is done when the listing can't be read after it, and doesn't offer it twice", async () => {
    const { page, server } = await openListing();
    await press(page, "Take it down");
    server.nextRead = ["lost", "lost"];
    await press(dialog(), "Take it down");
    expect(page.querySelector("[aria-labelledby=own]")!.textContent).toContain("Done.");
    expect(ownSteps(page)).toEqual([]);
    await press(page, "Try again");
    expect(page.querySelector("[aria-labelledby=own]")!.textContent).not.toContain("Done.");
    expect(ownWords(page)).toBe("You took this down.");
  });

  it("says so also when the page was read once more while the step was on its way", async () => {
    const { page, server } = await openListing();
    await press(page, "Take it down");
    const { answer, come } = later();
    server.next = [answer];
    await press(dialog(), "Take it down");
    await back();
    server.nextRead = ["lost", "lost"];
    await come(null);
    expect(page.querySelector("[aria-labelledby=own]")!.textContent).toContain("Done.");
    expect(ownSteps(page)).toEqual([]);
  });

  it("goes on at the listing also when a step is answered while the account is being checked", async () => {
    const { page, server } = await openListing();
    await press(page, "Take it down");
    const { answer, come } = later();
    server.next = [answer];
    await press(dialog(), "Take it down");
    const show = holdAccount();
    await back();
    await come(null);
    expect(document.activeElement).toBe(document.body);
    await show(sam);
    expect(focused()).toBe("Your listing");
  });

  it("goes on at the listing when the sign-in ended under a question and the same person is back", async () => {
    const { page, server } = await openListing();
    await press(page, "Take it down");
    server.signedIn = null;
    await back();
    expect(dialog()).toBeNull();
    server.signedIn = sam;
    await back();
    expect(focused()).toBe("Your listing");
    expect(server.sent).toEqual([]);
  });

  it("keeps a no beside the state that it brought, and drops it with the next one", async () => {
    let offerId = "";
    const { page, server, listingId } = await openListing({ prepare: async (context) => { ({ offerId } = await agree(context)); } });
    await press(page, "Show it again");
    await run(server.world, bea, { kind: "withdraw_offer", offerId });
    await press(dialog(), "Show it again");
    expect(ownWords(page)).toContain("On show until");
    expect(alertOf(page)).toContain("That can't be done to this listing now.");
    await server.world.expire(listingId);
    await press(page, "Take it down");
    expect(ownWords(page)).toContain("Its days are over");
    expect(alertOf(page)).toBeUndefined();
  });

  it("says a no again after the listing has changed on this page, and drops it with the state after the next", async () => {
    const { page, server, listingId } = await openListing({ prepare: agree });
    const rows = await server.world.reader(bea).read({ view: "enquiries", side: "buying" });
    const { offerId } = rows.ok ? rows.value.rows[0].offer! : { offerId: "" };
    await run(server.world, bea, { kind: "withdraw_offer", offerId });
    await back();
    server.next = ["lost"];
    await press(page, "Take it down");
    await press(dialog(), "Take it down");
    expect(alertOf(page)).toContain("we don’t know if this was saved");
    server.next = [refusal("MARKET_NOT_NOW")];
    await press(page, "Take it down");
    await press(dialog(), "Take it down");
    expect(alertOf(page)).toContain("That can't be done to this listing now.");
    await run(server.world, sam, { kind: "end_listing", listingId, outcome: "taken_down" });
    await press(page, "Take it down");
    expect(alertOf(page)).toBe("That can't be done to this listing now. Nothing was saved. Look at it again.");
    await back();
    expect(alertOf(page)).toBeUndefined();
  });

  it("holds no doubt about a step when the page showed what became of it before the answer got lost", async () => {
    const { page, server, listingId } = await openListing();
    const { answer, come } = later<"lost">();
    server.next = [answer];
    await press(page, "Take it down");
    await press(dialog(), "Take it down");
    await run(server.world, sam, { kind: "end_listing", listingId, outcome: "taken_down" });
    await back();
    expect(ownWords(page)).toBe("You took this down.");
    await come("lost");
    expect(alertOf(page)).toBeUndefined();
    expect(focused()).toBe("Your listing");
  });

  it("offers the steps after a yes: done, show it again, or take it down", async () => {
    const { page, saved } = await openListing({ prepare: agree });
    expect(page.textContent).toContain("You accepted an offer, so nobody else can make one now.");
    expect(ownSteps(page)).toEqual(["The sale is done", "Show it again", "Take it down"]);
    await press(page, "Show it again");
    await press(dialog(), "Show it again");
    expect((await saved())?.state).toBe("open");
    expect(ownSteps(page)).toEqual(["Change it", "Take it down"]);
  });

  it("offers no other listing of a bottle that was sold, and leads to the page where the bottle is taken out", async () => {
    const { page, bottleId } = await openListing({ prepare: agree });
    expect(named(page, "See the bottle’s page")).toBeUndefined();
    await press(page, "The sale is done");
    await press(dialog(), "The sale is done");
    expect(ownWords(page)).toBe("You said that the sale is done.");
    expect(named(page, "List the bottle again")).toBeUndefined();
    expect(named(page, "See the bottle’s page").getAttribute("href")).toBe(`/pilot/bottles?id=${bottleId}`);
  });

  it("ends it as done, and can't show it again once the bottle is opened", async () => {
    const { page, saved } = await openListing({ prepare: async (context) => { await agree(context); await context.server.world.useBottle(context.bottleId); } });
    expect(ownSteps(page)).toEqual(["The sale is done", "Take it down"]);
    await press(page, "The sale is done");
    await press(dialog(), "The sale is done");
    expect((await saved())?.own?.outcome).toBe("finished");
    expect(page.textContent).toContain("You said that the sale is done.");
    expect(named(page, "List the bottle again")).toBeUndefined();
    expect(named(page, "See the bottle’s page")).toBeUndefined();
  });

  it("takes the doubt away once the page shows what became of it, and starts the same step anew later", async () => {
    const { server, listingId, page, saved } = await openListing({ prepare: agree });
    server.next = ["saved but lost"];
    await press(page, "Show it again");
    await press(dialog(), "Show it again");
    expect((await saved())?.state).toBe("open");
    expect(alertOf(page)).toBeUndefined();
    expect(document.activeElement?.textContent).toBe("Your listing");
    // Bea offers again, and Sam says yes on another device.
    const enquiries = await server.world.reader(sam).read({ view: "enquiries", side: "selling", listingId });
    const { enquiryId } = enquiries.ok ? enquiries.value.rows[0] : { enquiryId: "" };
    const { offerId } = await run(server.world, bea, { kind: "make_offer", enquiryId, seenVersion: 1, price: { amountMinor: "15000", currency: "EUR" }, terms: "market-terms-test-1" });
    await run(server.world, sam, { kind: "accept_offer", offerId, terms: "market-terms-test-1" });
    await back();
    await press(page, "Show it again");
    await press(dialog(), "Show it again");
    expect((await saved())?.state).toBe("open");
  });

  it("says that nothing was done now when only an earlier try was, and the listing has moved on since", async () => {
    const { page, server } = await openListing({ prepare: agree });
    await press(page, "Show it again");
    server.next = ["saved but lost"];
    server.nextRead = ["lost", "lost"];
    await press(dialog(), "Show it again");
    // On another device: another offer, and another yes.
    const rows = await server.world.reader(bea).read({ view: "enquiries", side: "buying" });
    const enquiryId = rows.ok ? rows.value.rows[0].enquiryId : "";
    const { offerId } = await run(server.world, bea, { kind: "make_offer", enquiryId, seenVersion: 1, price: { amountMinor: "14000", currency: "EUR" }, terms: "market-terms-test-1" });
    await run(server.world, sam, { kind: "accept_offer", offerId, terms: "market-terms-test-1" });
    // This page can't be read again, so it still shows the first yes.
    server.nextRead = Array<"lost">(4).fill("lost");
    await press(page, "Show it again");
    await press(dialog(), "Show it again");
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(page.textContent).toContain("Your first try was saved.");
    expect(page.textContent).not.toContain("Done.");
    server.nextRead = [];
    await back();
    expect(page.textContent).toContain("Your first try was saved, and this was changed again after that. Nothing was saved now.");
    server.next = [refusal("SAFETY_SLOW_DOWN", 429)];
    await press(page, "Show it again");
    await press(dialog(), "Show it again");
    expect(alertOf(page)).toContain("Try again later.");
    expect(page.textContent).not.toContain("Your first try");
    await press(page, "Show it again");
    await press(dialog(), "Show it again");
    expect(ownWords(page)).toContain("On show until");
  });

  it("lets go of a doubt about a step when the listing has moved on another way since, because the step would have ended it", async () => {
    let offerId = "";
    const { page, server } = await openListing({ prepare: async (context) => { ({ offerId } = await askAndOffer(context)); } });
    await press(page, "Take it down");
    server.next = ["lost"];
    await press(dialog(), "Take it down");
    await back();
    expect(alertOf(own(page))).toContain("We didn’t get a clear answer");
    await run(server.world, sam, { kind: "accept_offer", offerId, terms });
    await back();
    expect(ownWords(page)).toBe("You accepted an offer, so nobody else can make one now.");
    expect(alertOf(own(page))).toBeUndefined();
    expect(ownSteps(page)).toContain("Take it down");
  });

  it("lets go of it also when another step was refused since", async () => {
    let offerId = "";
    const { page, server } = await openListing({ prepare: async (context) => { ({ offerId } = await agree(context)); } });
    await press(page, "The sale is done");
    server.next = ["lost", refusal("MARKET_NOT_NOW")];
    await press(dialog(), "The sale is done");
    await press(page, "Take it down");
    await press(dialog(), "Take it down");
    expect(alertOf(own(page))).toContain("This try was refused");
    await run(server.world, bea, { kind: "withdraw_offer", offerId });
    await back();
    expect(ownWords(page)).toContain("On show until");
    expect(alertOf(own(page))).toBeUndefined();
  });

  it("leaves the focus in an open question when a doubt ends under it", async () => {
    const { page, server, listingId } = await openListing();
    await press(page, "Take it down");
    server.next = ["lost"];
    await press(dialog(), "Take it down");
    await server.world.expire(listingId);
    const { answer, come } = later();
    server.nextRead = [answer, answer];
    await press(page, "Take it down");
    named(dialog(), "Not now").focus();
    await come(null);
    expect(ownWords(page)).toContain("Its days are over");
    expect(alertOf(own(page))).toBeUndefined();
    expect(document.activeElement).toBe(named(dialog(), "Not now"));
  });

  it("says nothing of a first try any more once the page has shown what it did, also when the same step can be taken again", async () => {
    const { page, server, listingId } = await openListing({ prepare: agree });
    await press(page, "Show it again");
    server.next = ["saved but lost"];
    server.nextRead = ["lost", "lost"];
    await press(dialog(), "Show it again");
    server.nextRead = ["lost", "lost"];
    await press(page, "Show it again");
    server.nextRead = [];
    await press(dialog(), "Show it again");
    expect(server.sent[1].operationKey).toBe(server.sent[0].operationKey);
    expect(ownWords(page)).toContain("On show until");
    const card = await server.world.reader(bea).read({ view: "listing", id: listingId });
    const seenVersion = card.ok ? card.value.listingVersion : 0, enquiryId = card.ok ? card.value.enquiryId! : "";
    const { offerId } = await run(server.world, bea, { kind: "make_offer", enquiryId, seenVersion, price: { amountMinor: "16000", currency: "EUR" }, terms });
    await run(server.world, sam, { kind: "accept_offer", offerId, terms });
    await back();
    expect(ownWords(page)).toBe("You accepted an offer, so nobody else can make one now.");
    expect(own(page).textContent).not.toContain("Your first try was saved");
  });

  it("says nothing about a change when an earlier try was saved and still stands", async () => {
    const { page, server } = await openListing({ prepare: agree });
    await press(page, "Show it again");
    server.next = ["saved but lost"];
    server.nextRead = ["lost", "lost"];
    await press(dialog(), "Show it again");
    const { answer, come } = later<"lost">();
    server.nextRead = [answer, answer];
    await press(page, "Show it again");
    await press(dialog(), "Show it again");
    await come("lost");
    expect(page.textContent).not.toContain("changed again");
    expect(ownWords(page)).toContain("On show until");
  });

  it("says the no about another step once the page shows that the first was saved, and stays there", async () => {
    const { page, server } = await openListing({ prepare: agree });
    await press(page, "The sale is done");
    server.next = ["saved but lost"];
    server.nextRead = ["lost", "lost"];
    await press(dialog(), "The sale is done");
    server.nextRead = ["lost", "lost"];
    await press(page, "Take it down");
    await press(dialog(), "Take it down");
    expect(ownWords(page)).toBe("You said that the sale is done.");
    expect(alertOf(page)).toBe("That can't be done to this listing now. Nothing was saved. Look at it again.");
    expect(focused()).toBe(alertOf(page));
  });

  it("keeps the steps and says why after a no", async () => {
    const { server, page } = await openListing();
    server.next = [refusal("SAFETY_SLOW_DOWN", 429)];
    await press(page, "Take it down");
    await press(dialog(), "Take it down");
    expect(dialog()).toBeNull();
    expect(alertOf(page)).toBeTruthy();
    expect(document.activeElement?.getAttribute("role")).toBe("alert");
    expect(ownSteps(page)).toEqual(["Change it", "Take it down"]);
    // The person may have settled it when they come back.
    await back();
    expect(alertOf(page)).toBeUndefined();
    expect(focused()).toBe("Your listing");
  });

  it("takes the focus from nobody who went on before the page showed what became of a step", async () => {
    const { page, server } = await openListing({ prepare: agree });
    const { answer, come } = later();
    await press(page, "Show it again");
    server.next = ["saved but lost"];
    server.nextRead = [answer];
    await press(dialog(), "Show it again");
    expect(document.activeElement).toBe(page.querySelector("[role=alert]"));
    const link = named(page, "See the wine’s page");
    link.focus();
    await come(null);
    expect(ownWords(page)).toBe("On show until January 25, 2027.");
    expect(alertOf(page)).toBeUndefined();
    expect(document.activeElement).toBe(link);
  });

  it("goes on at the nearest place when what has the focus goes with a read", async () => {
    const { page, server, listingId } = await openListing();
    named(page, "Take it down").focus();
    await run(server.world, sam, { kind: "end_listing", listingId, outcome: "taken_down" });
    await back();
    expect(focused()).toBe("Your listing");
  });
});
