// @vitest-environment happy-dom
import { act } from "react";
import { describe, expect, it } from "vitest";

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";

import { openListing, past, type Context } from "./listing-test-helpers";
import { agree, alertOf, askAndOffer, back, bea, cutOff, elsewhere, holdAccount, later, named, onScreens, press, refusal, run, sam, terrasses, type } from "./market-test-helpers";

const ownWords = (page: Element) => page.querySelector("[aria-labelledby=own] [role=status]")?.textContent;

onScreens();

describe("the seller's own listing", () => {
  it("changes the price and the note, and leaves the rest as it is", async () => {
    const { server, page, saved } = await openListing({ history: past });
    const { own } = (await saved())!;
    await press(page, "Change it");
    expect([...page.querySelectorAll<HTMLInputElement>("form [name]:not([type=checkbox])")].map(({ value }) => value)).toEqual(["180.00", "EUR", "One of three."]);
    expect(document.activeElement?.textContent).toBe("Change your listing");
    await type(page, "amount", "200");
    await type(page, "note", "");
    await press(page, "Save");
    expect(server.sent[0].command).toMatchObject({ kind: "change_listing", seenVersion: 1, price: { amountMinor: "20000", currency: "EUR" }, note: null, historyIds: [...own!.historyIds].sort() });
    expect(page.textContent).toContain("EUR 200.00");
    expect(page.querySelector("section [role=status]")?.textContent).toBe("Saved. On show until January 25, 2027.");
    expect(document.activeElement?.textContent).toBe("Your listing");
    expect(page.querySelector("form")).toBeNull();
  });

  it("shows what is saved now when it was changed elsewhere, keeps the words and then saves over it", async () => {
    const { server, listingId, page, saved } = await openListing();
    await press(page, "Change it");
    await type(page, "note", "My new words");
    await run(server.world, sam, { kind: "change_listing", listingId, seenVersion: 1, price: null, note: "From the other tab", historyIds: [] });
    await press(page, "Save");
    expect(alertOf(page)).toContain("This listing changed after you opened it.");
    expect(page.textContent).toContain("From the other tab");
    expect(page.querySelector<HTMLTextAreaElement>("[name=note]")?.value).toBe("My new words");
    await press(page, "Save");
    expect((await saved())?.note).toBe("My new words");
  });

  it("says so when the listing was changed elsewhere before it saves over that", async () => {
    const { server, listingId, page, saved } = await openListing();
    await press(page, "Change it");
    await type(page, "note", "My new words");
    await run(server.world, sam, { kind: "change_listing", listingId, seenVersion: 1, price: { amountMinor: "20000", currency: "EUR" }, note: null, historyIds: [] });
    await back();
    expect(page.querySelector("form")!.textContent).toContain("This listing was changed after you opened this form. Saving replaces what is saved now: its price and note stand above, and the history it shows stands further down this page.");
    expect(page.textContent).toContain("EUR 200.00");
    await press(page, "Save");
    expect(await saved()).toMatchObject({ note: "My new words", price: { amountMinor: "18000" } });
  });

  it("leads to the bottle when it has lost its wine page", async () => {
    const { server, bottleId, page } = await openListing();
    await server.world.linkWine(bottleId, null);
    await press(page, "Change it");
    await press(page, "Save");
    expect(named(page, "Open the bottle in another tab").getAttribute("href")).toBe(`/pilot/bottles?id=${bottleId}`);
  });

  it("goes to the first wrong field of a change", async () => {
    const { server, page } = await openListing();
    await press(page, "Change it");
    await type(page, "amount", "1,800");
    await press(page, "Save");
    expect(document.activeElement).toBe(page.querySelector("[name=amount]"));
    expect(server.sent).toEqual([]);
  });

  it("says what is wrong with a note that is too long", async () => {
    const { server, page } = await openListing();
    await press(page, "Change it");
    await type(page, "note", "x".repeat(1001));
    await press(page, "Save");
    const field = page.querySelector<HTMLTextAreaElement>("[name=note]")!;
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)?.textContent)).toContain("Shorten the note to 1000 characters.");
    expect(server.sent).toEqual([]);
  });

  it("goes back to what is saved when the person clears what they typed, with nothing wrong left on it", async () => {
    const { page } = await openListing();
    await press(page, "Change it");
    await type(page, "amount", "1,800");
    await press(page, "Save");
    expect(page.querySelector("[aria-invalid]")).not.toBeNull();
    const connect = cutOff();
    await back();
    await press(page, "Clear what I typed");
    connect();
    await press(page, "Try again");
    expect(page.querySelector<HTMLInputElement>("[name=amount]")?.value).toBe("180.00");
    expect(page.querySelector("[aria-invalid]")).toBeNull();
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
  });

  it("is still while a change is being saved", async () => {
    const { server, page } = await openListing();
    await press(page, "Change it");
    const { answer, come } = later();
    server.next = [answer];
    await press(page, "Save");
    expect([...page.querySelectorAll<HTMLInputElement>("form [name], form button")].map(({ disabled }) => disabled)).toEqual([true, true, true, true, true]);
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/collection")).toBe(false); });
    await come(null);
    expect(ownWords(page)).toContain("Saved.");
  });

  it("holds the page while a change is typed, and lets go after Cancel", async () => {
    const { page } = await openListing();
    await press(page, "Change it");
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
    await type(page, "note", "My new words");
    // The link itself asks first, and the form says why.
    const link = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => { named(page, "See the wine’s page").dispatchEvent(link); });
    expect(link.defaultPrevented).toBe(true);
    expect(alertOf(page)).toBe("Save this or cancel it before you leave this page.");
    await press(page, "Cancel");
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
    expect(page.textContent).toContain("One of three.");
    expect(ownWords(page)).toBe("On show until January 25, 2027.");
  });

  it("lists it again after its days are over", async () => {
    const { server, page, saved } = await openListing({ prepare: ({ server: { world }, listingId }) => world.expire(listingId) });
    expect(page.textContent).toContain("Its days are over, so it’s off show until you save it again.");
    server.time.now += 1000;
    await press(page, "List it again");
    await press(page, "Save");
    expect((await saved())?.state).toBe("open");
    expect(page.textContent).toContain("On show until January 25, 2027.");
  });

  it("says before a change what it does to offers that wait", async () => {
    const { page } = await openListing({ prepare: askAndOffer });
    await press(page, "Change it");
    expect(page.querySelector("form")!.textContent).toContain("If members then read anything new, offers that wait are closed.");
  });

  it("tells the seller that the bottle was opened after the yes", async () => {
    const { page } = await openListing({ prepare: async (context) => { await agree(context); await context.server.world.useBottle(context.bottleId); } });
    expect(ownWords(page)).toBe("You accepted an offer, so nobody else can make one now. The bottle was opened or taken out of your collection.");
  });

  it.each([
    ["their name is hidden", ({ server: { world } }: Context) => world.set(sam, { consent: "withdrawn" }), "Members can’t see your name now, so they may not see this listing. Your profile or the Safety page says why."],
    ["the wine’s page is gone", ({ server: { world } }: Context) => world.hide("wine_page", terrasses.wineId), "members can’t find this in the list now. They can if the page comes back, or once you link the bottle to another page and save this again."],
  ])("tells the seller why members may miss an open listing when %s", async (_, prepare, words) => {
    const { page } = await openListing({ prepare });
    expect(ownWords(page)).toContain(words);
    expect(ownWords(page)).not.toContain("On show");
  });

  it.each([
    ["is open", () => null, "Members read it like this.", null],
    ["was taken down after a yes", async (context: Context) => { await agree(context); await run(context.server.world, sam, { kind: "end_listing", listingId: context.listingId, outcome: "taken_down" }); }, "Only you can still read this.", 0],
    ["was sold", async (context: Context) => { await agree(context); await run(context.server.world, sam, { kind: "end_listing", listingId: context.listingId, outcome: "finished" }); }, "Only you and the buyer can still read this.", 2],
    ["was sold, and their name is hidden now", async (context: Context) => { await agree(context); await run(context.server.world, sam, { kind: "end_listing", listingId: context.listingId, outcome: "finished" }); await context.server.world.set(sam, { consent: "withdrawn" }); }, "Only you can still read this.", 0],
    ["is open but their name is hidden", ({ server: { world } }: Context) => world.set(sam, { consent: "withdrawn" }), null, null],
  ])("says who reads the history when the listing %s", async (_, prepare, words, lines) => {
    const { page, server, listingId } = await openListing({ history: past, prepare });
    const said = ["Members read it like this.", "Only you can still read this.", "Only you and the buyer can still read this."].filter((one) => page.textContent!.includes(one));
    expect(said).toEqual(words ? [words] : []);
    if (lines === null) return;
    // The buyer reads as much as that says.
    const answer = await server.world.reader(bea).read({ view: "listing", id: listingId });
    expect(answer.ok ? answer.value.history : []).toHaveLength(lines);
  });

  it("says so when the seller shows no history, and nothing about who reads it", async () => {
    const { page } = await openListing();
    expect(page.textContent).toContain("You show no history of this bottle.");
    expect(page.textContent).not.toContain("Members read it like this.");
  });

  it("speaks to the seller as the seller, and lets nobody report their own", async () => {
    const { page } = await openListing();
    for (const words of ["What you ask. Terroir doesn’t check it.", "Your note"]) expect(page.textContent).toContain(words);
    expect(page.textContent).not.toMatch(/Offered by|The seller’s note|the seller asks/);
    expect(named(page, "Report")).toBeUndefined();
    await elsewhere();
    expect((await openListing({ price: null })).page.textContent).toContain("You wait for offers.");
  });

  it("leads to the collection when the wine's page is gone, where the bottle can get another", async () => {
    const { page } = await openListing({ prepare: ({ server: { world } }) => world.hide("wine_page", terrasses.wineId) });
    expect(named(page, "Go to your collection").getAttribute("href")).toBe("/pilot/collection");
  });

  it("goes to the reason for a no also when it came while the account was being checked", async () => {
    const { page, server } = await openListing();
    await press(page, "Change it");
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(page, "Save");
    const show = holdAccount();
    await back();
    (document.activeElement as HTMLElement).blur();
    await come(refusal("SAFETY_SLOW_DOWN", 429));
    expect(document.activeElement).toBe(document.body);
    await show(sam);
    expect(document.activeElement).toBe(page.querySelector("[role=alert]"));
  });

  it.each([["open", () => null, []], ["run out", ({ server: { world }, listingId }: Context) => world.expire(listingId), ["List it again"]], ["agreed", agree, ["The sale is done"]]] as const)(
    "has one main button at most when it is %s, also while it is changed", async (_, prepare, words) => {
      const { page } = await openListing({ prepare });
      const main = () => [...page.querySelectorAll("[data-tone=primary]")].map(({ textContent }) => textContent);
      expect(main()).toEqual(words);
      const change = named(page, "Change it");
      if (!change) return;
      await press(page, "Change it");
      expect(main()).toEqual(["Save"]);
    },
  );

  it("leaves the focus where the person went while a change was on its way", async () => {
    const { server, page } = await openListing();
    await press(page, "Change it");
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(page, "Save");
    const link = named(page, "See the wine’s page");
    link.focus();
    await come(refusal("SAFETY_SLOW_DOWN", 429));
    expect(alertOf(page)).toBeTruthy();
    expect(document.activeElement).toBe(link);
    const yes = later();
    server.next = [yes.answer];
    await press(page, "Save");
    link.focus();
    await yes.come(null);
    expect(page.querySelector("form")).toBeNull();
    expect(document.activeElement).toBe(link);
  });
});
