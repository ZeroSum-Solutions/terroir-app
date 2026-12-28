// @vitest-environment happy-dom
import { act } from "react";
import { describe, expect, it } from "vitest";

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";

import { openListing } from "./listing-test-helpers";
import { alertOf, askAndOffer, back, bea, buttons, dialog, focused, later, named, onScreens, press, refusal, run, sam, terrasses, type, uuid, ways } from "./market-test-helpers";

const ownWords = (page: Element) => page.querySelector("[aria-labelledby=own] [role=status]")?.textContent;
const ownSteps = (page: Element) => buttons(page.querySelector("[aria-labelledby=own]")!);

onScreens();

describe("what the form for a change keeps and says when something else happens", () => {
  it("closes the form when it can't be changed any more, says so, and doesn't open it again by itself", async () => {
    const context = { offerId: "" };
    const { server, page, saved } = await openListing({ prepare: async (it) => { context.offerId = (await askAndOffer(it)).offerId; } });
    await press(page, "Change it");
    await type(page, "note", "My new words");
    await run(server.world, sam, { kind: "accept_offer", offerId: context.offerId, terms: "market-terms-test-1" });
    await press(page, "Save");
    expect(page.querySelector("form")).toBeNull();
    expect(ownWords(page)).toBe("It can’t be changed any more, so the form was closed. This page shows what is saved. You accepted an offer, so nobody else can make one now.");
    expect(document.activeElement?.textContent).toBe("Your listing");
    // The words aren't lost with the form, also not with the next step.
    const left = "What you typed isn’t in your listing:180.00 EUR\nMy new words";
    expect(page.textContent).toContain(left);
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/collection")).toBe(false); });
    await press(page, "Show it again");
    await press(dialog(), "Show it again");
    expect((await saved())?.state).toBe("open");
    expect(page.querySelector("form")).toBeNull();
    expect(ownWords(page)).toBe("On show until January 25, 2027.");
    expect(page.textContent).toContain(left);
    await press(page, "Drop what I typed");
    expect(page.textContent).not.toContain("My new words");
    expect(focused()).toBe("Your listing");
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
  });

  it("lets go of words from a closed form once the listing says them, and not before", async () => {
    const { server, page, listingId } = await openListing();
    /** Another device puts the listing on hold under an open form, and gives it free again. */
    const holdUnder = async (typed: string | null) => {
      await press(page, "Change it");
      if (typed) await type(page, "note", typed);
      await server.world.set(sam, { suspended: true });
      await back();
      expect(page.querySelector("form")).toBeNull();
      await server.world.set(sam, { suspended: false });
      await back();
    };
    const left = () => page.querySelector("[aria-labelledby=own] .whitespace-pre-line")?.textContent;
    await holdUnder("My first words");
    expect(left()).toBe("180.00 EUR\nMy first words");
    await holdUnder(null);
    expect(left()).toBe("180.00 EUR\nMy first words");
    for (let turn = 0; turn < 2; turn += 1) await holdUnder("My second words");
    expect(left()).toBe("180.00 EUR\nMy first words\n\n180.00 EUR\nMy second words");
    await press(page, "Change it");
    await type(page, "note", "My first words");
    server.nextRead = ["lost", "lost"];
    await press(page, "Save");
    expect(ownWords(page)).toBe("Saved. ");
    expect(left()).toBe("180.00 EUR\nMy second words");
    await run(server.world, sam, { kind: "change_listing", listingId, seenVersion: 2, price: { amountMinor: "18000", currency: "EUR" }, note: "My second words", historyIds: [] });
    await back();
    expect(left()).toBeUndefined();
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
  });

  it("says only what became of the listing once the next step is taken after the form was closed", async () => {
    const context = { offerId: "" };
    const { server, page } = await openListing({ prepare: async (it) => { context.offerId = (await askAndOffer(it)).offerId; } });
    await press(page, "Change it");
    await run(server.world, sam, { kind: "accept_offer", offerId: context.offerId, terms: "market-terms-test-1" });
    await back();
    expect(ownWords(page)).toContain("so the form was closed");
    // Nothing was typed, so nothing is held.
    expect(page.textContent).not.toContain("What you typed");
    await press(page, "Take it down");
    await press(dialog(), "Take it down");
    expect(ownWords(page)).toBe("You took this down.");
  });

  it("stops saying that it can't be changed once it can again", async () => {
    const context = { offerId: "" };
    const { server, page } = await openListing({ prepare: async (it) => { context.offerId = (await askAndOffer(it)).offerId; } });
    await press(page, "Change it");
    await run(server.world, sam, { kind: "accept_offer", offerId: context.offerId, terms: "market-terms-test-1" });
    await back();
    expect(ownWords(page)).toContain("so the form was closed");
    await run(server.world, bea, { kind: "withdraw_offer", offerId: context.offerId });
    await back();
    expect(named(page, "Change it")).toBeDefined();
    expect(ownWords(page)).toBe("On show until January 25, 2027.");
  });

  it("keeps the words in sight when the listing can't be found while they are sent, until the person drops them", async () => {
    const { server, listingId, page } = await openListing();
    await press(page, "Change it");
    await type(page, "note", "My new words");
    await server.world.hide("listing", listingId);
    await press(page, "Save");
    expect(alertOf(page)).toBe("We can't find that. It may have been removed.");
    expect(page.textContent).toContain("This wasn’t saved:180.00 EUR\nMy new words");
    expect(focused()).toContain("We can't find that.");
    await back();
    expect(page.textContent).toContain("My new words");
    await press(page, "Drop what I typed");
    expect(page.querySelector("form")).toBeNull();
    expect(focused()).toContain("We can't find that.");
    expect(ways(page)).toEqual(["See your listings"]);
  });

  it("says that nothing was saved also when nothing can be read after that", async () => {
    const { server, page } = await openListing();
    await press(page, "Change it");
    await type(page, "note", "My new words");
    server.next = [refusal("MARKET_NOT_FOUND", 404)];
    server.nextRead = ["lost", "lost"];
    await press(page, "Save");
    expect(alertOf(page.querySelector("form")!)).toBe("We can't find that. It may have been removed. Nothing was saved.");
  });

  it("keeps what was typed when the read meets the end of the sign-in first", async () => {
    const { server, page } = await openListing();
    await press(page, "Change it");
    await type(page, "note", "My new words");
    server.next = ["lost"];
    server.signedIn = null;
    await press(page, "Save");
    expect(alertOf(page)).toContain("You’re signed out.");
    server.signedIn = sam;
    await back();
    expect(page.querySelector<HTMLTextAreaElement>("[name=note]")?.value).toBe("My new words");
    expect(page.querySelector("form")?.closest("[hidden]")).toBeNull();
  });

  it("closes the form as saved when only the answer got lost", async () => {
    const { server, page } = await openListing();
    await press(page, "Change it");
    await type(page, "amount", "200");
    server.next = ["saved but lost"];
    await press(page, "Save");
    expect(server.sent).toHaveLength(1);
    expect(page.querySelector("form")).toBeNull();
    expect(ownWords(page)).toBe("Saved. On show until January 25, 2027.");
    expect(page.textContent).toContain("EUR 200.00");
    await press(page, "Change it");
    expect(ownWords(page)).toBe("On show until January 25, 2027.");
  });

  it("keeps what was typed since then when only the answer got lost", async () => {
    const { server, page, saved } = await openListing();
    await press(page, "Change it");
    await type(page, "amount", "200");
    server.next = ["saved but lost"];
    server.nextRead = ["lost", "lost"];
    await press(page, "Save");
    await type(page, "note", "My new words");
    await back();
    expect(page.textContent).toContain("EUR 200.00");
    expect(page.querySelector<HTMLTextAreaElement>("[name=note]")?.value).toBe("My new words");
    // That try is settled, and this is another one.
    expect(alertOf(page)).toBeUndefined();
    await press(page, "Save");
    expect(await saved()).toMatchObject({ note: "My new words", price: { amountMinor: "20000" } });
    expect(page.querySelector("form")).toBeNull();
  });

  it.each([
    ["another price", { amountMinor: "19000", currency: "EUR" } as const, "My new words"], ["another note", { amountMinor: "20000", currency: "EUR" } as const, "From the other tab"],
  ])("doesn't take %s from another tab for what was typed here", async (_, price, note) => {
    const { server, listingId, page } = await openListing();
    await press(page, "Change it");
    await type(page, "amount", "200");
    await type(page, "note", "My new words");
    server.next = ["lost"];
    await press(page, "Save");
    await run(server.world, sam, { kind: "change_listing", listingId, seenVersion: 1, price, note, historyIds: [] });
    await back();
    expect([...page.querySelectorAll<HTMLInputElement>("form [name]")].map(({ value }) => value)).toEqual(["200", "EUR", "My new words"]);
    expect(ownWords(page)).not.toContain("Saved.");
  });

  it("settles a doubt about an earlier change once the page shows what stands now, and says that it was changed", async () => {
    const { page, server } = await openListing();
    await press(page, "Change it");
    await type(page, "amount", "170");
    server.next = ["saved but lost"];
    server.nextRead = ["lost", "lost"];
    await press(page, "Save");
    await type(page, "amount", "175");
    await press(page, "Save");
    expect(page.textContent).toContain("EUR 170.00");
    expect(alertOf(page)).toBe("This listing changed after you opened it. Nothing was saved. Look at it again.");
    await back();
    expect(alertOf(page)).toBeUndefined();
    expect(page.querySelector("form")!.textContent).toContain("This listing was changed after you opened this form.");
    expect(page.querySelector<HTMLInputElement>("[name=amount]")!.value).toBe("175");
  });

  it("leaves the focus with somebody who types on while a slow read settles the doubt", async () => {
    const { page, server } = await openListing();
    await press(page, "Change it");
    await type(page, "amount", "170");
    const { answer, come } = later();
    server.next = ["saved but lost"];
    server.nextRead = [answer, answer, answer, answer];
    await press(page, "Save");
    await type(page, "amount", "175");
    await press(page, "Save");
    expect(focused()).toContain("we still don’t know if the first one was saved");
    const field = page.querySelector<HTMLElement>("[name=note]")!;
    field.focus();
    await come(null);
    expect(alertOf(page)).toContain("This listing changed after you opened it.");
    expect(document.activeElement).toBe(field);
  });

  it("settles it also when the next change got no answer either and the one after that was refused", async () => {
    const { page, server } = await openListing();
    await press(page, "Change it");
    await type(page, "amount", "170");
    server.next = ["saved but lost", "lost"];
    server.nextRead = ["lost", "lost"];
    await press(page, "Save");
    await type(page, "amount", "175");
    await press(page, "Save");
    expect(page.textContent).toContain("EUR 170.00");
    expect(alertOf(page)).toContain("We didn’t get a clear answer");
    server.next = [refusal("SAFETY_SLOW_DOWN", 429)];
    await press(page, "Send again");
    expect(alertOf(page)).toContain("Try again later.");
  });

  it("says that it was changed also while there is a doubt about an earlier change", async () => {
    const { page, server, bottleId } = await openListing();
    await press(page, "Change it");
    await type(page, "amount", "170");
    server.next = ["lost"];
    await press(page, "Save");
    await type(page, "amount", "175");
    await server.world.correctYear(bottleId, { ...terrasses, editionId: uuid(702), vintage: 2018 });
    await press(page, "Save");
    expect(alertOf(page.querySelector("form")!)).toContain("we still don’t know if the first one was saved");
    expect(page.querySelector("form")!.textContent).toContain("This listing was changed after you opened this form.");
  });

  it("brings back no words that were dropped while the next change was on its way", async () => {
    const { page, server } = await openListing();
    await press(page, "Change it");
    await type(page, "note", "My first words");
    await server.world.set(sam, { suspended: true });
    await back();
    await server.world.set(sam, { suspended: false });
    await back();
    expect(page.textContent).toContain("What you typed isn’t in your listing:180.00 EUR\nMy first words");
    await press(page, "Change it");
    await type(page, "note", "My second words");
    const { answer, come } = later();
    server.next = [answer];
    await press(page, "Save");
    await press(page, "Drop what I typed");
    await come(null);
    expect(ownWords(page)).toContain("Saved.");
    expect(page.textContent).not.toContain("My first words");
    expect(requestWorkspaceNavigation("/pilot/market")).toBe(true);
  });

  it("doesn't take a listing for saved that is as it was", async () => {
    const { server, page } = await openListing();
    await press(page, "Change it");
    server.next = ["lost"];
    await press(page, "Save");
    expect(alertOf(page)).toContain("we don’t know if this was saved");
    expect(named(page, "Send again")).toBeDefined();
    await type(page, "note", "Something else");
    expect(named(page, "Send again")).toBeUndefined();
    expect(named(page, "Save")).toBeDefined();
  });

  it("doesn't take a corrected year for the change whose answer got lost", async () => {
    const { server, page, bottleId } = await openListing();
    await press(page, "Change it");
    server.next = ["lost"];
    await press(page, "Save");
    await server.world.correctYear(bottleId, { ...terrasses, editionId: uuid(702), vintage: 2003 });
    await back();
    expect(page.textContent).toContain("2003");
    expect(ownWords(page)).not.toContain("Saved.");
    expect(alertOf(page)).toContain("we don’t know if this was saved");
    expect(page.querySelector("form")).not.toBeNull();
  });

  it("closes it as saved also when nothing but the days has changed", async () => {
    const { server, page } = await openListing({ prepare: ({ server: { world }, listingId }) => world.expire(listingId) });
    server.time.now += 1000;
    await press(page, "List it again");
    server.next = ["saved but lost"];
    await press(page, "Save");
    expect(page.querySelector("form")).toBeNull();
    expect(ownWords(page)).toBe("Saved. On show until January 25, 2027.");
    expect(alertOf(page)).toBeUndefined();
  });

  it("says “Saved.” when the listing was read again while the change was on its way", async () => {
    const { server, page } = await openListing();
    await press(page, "Change it");
    await type(page, "amount", "200");
    const { answer, come } = later();
    server.next = [answer];
    await press(page, "Save");
    await back();
    server.nextRead = ["lost", "lost"];
    await come(null);
    expect(ownWords(page)).toBe("Saved. ");
  });

  it("doesn't say “Saved.” beside a doubt about the next step", async () => {
    const { server, page } = await openListing();
    await press(page, "Change it");
    await press(page, "Save");
    expect(ownWords(page)).toContain("Saved.");
    server.next = ["lost"];
    await press(page, "Take it down");
    await press(dialog(), "Take it down");
    expect(alertOf(page)).toContain("we don’t know if this was saved");
    expect(ownWords(page)).toBe("On show until January 25, 2027.");
  });

  it("sends the same change again when nothing shows that it was saved", async () => {
    const { server, page } = await openListing();
    await press(page, "Change it");
    await type(page, "amount", "200");
    server.next = ["lost"];
    await press(page, "Save");
    await press(page, "Send again");
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(ownWords(page)).toContain("Saved.");
  });

  it("says only “Saved.” until it has read what stands now, and drops it with the next state", async () => {
    const { server, listingId, page } = await openListing({ prepare: ({ server: { world }, listingId: id }) => world.expire(id) });
    await press(page, "List it again");
    expect(focused()).toBe("List it again");
    server.nextRead = ["lost"];
    await press(page, "Save");
    expect(ownWords(page)).toBe("Saved. ");
    // The form would open with the words from before that change.
    expect(ownSteps(page)).toEqual(["Take it down"]);
    await press(page, "Try again");
    expect(ownWords(page)).toBe("Saved. On show until January 25, 2027.");
    await run(server.world, sam, { kind: "end_listing", listingId, outcome: "taken_down" });
    await back();
    expect(ownWords(page)).toBe("You took this down.");
  });

  it("keeps what was typed when the sign-in ended", async () => {
    const { server, page } = await openListing();
    await press(page, "Change it");
    await type(page, "note", "My new words");
    server.signedIn = null;
    await press(page, "Save");
    expect(named(page, "Sign in in another tab")).toBeDefined();
    expect(page.querySelector<HTMLTextAreaElement>("[name=note]")?.value).toBe("My new words");
  });
});
