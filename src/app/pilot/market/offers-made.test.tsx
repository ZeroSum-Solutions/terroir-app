// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { cleanup, mount } from "@/test/render";

import { eur, openAsked, terms } from "./listing-test-helpers";
import { alertOf, back, dialog, focused, later, named, onScreens, press, primaries, refusal, run, sam, section, settle, show, terrasses, type, uuid, ways } from "./market-test-helpers";
import { MyQuestions } from "./questions";

const mine = (page: Element) => section(page, "Your offer");
/** The offer form, with an amount in it. */
async function write(page: Element, amount: string, button = "Make an offer") {
  await press(page, button);
  await type(page, "amount", amount);
}

onScreens();

describe("what became of the reader's offer", () => {
  it("lets an offer that waits be taken back, after a second yes", async () => {
    const { page, server, offerId, latest } = await openAsked({ offer: eur("15000") });
    await press(page, "Take it back");
    expect(server.sent).toEqual([]);
    expect(dialog().textContent).toContain("Take back your offer of EUR 150.00?");
    expect(dialog().textContent).toContain("If they said yes just now, the sale is off.");
    await press(dialog(), "Take it back");
    expect(server.sent.map(({ command }) => command)).toEqual([{ kind: "withdraw_offer", offerId }]);
    expect((await latest())?.state).toBe("withdrawn");
    expect(mine(page).textContent).toContain("You took back your offer of EUR 150.00.");
    expect(named(page, "Take it back")).toBeUndefined();
    expect(document.activeElement?.textContent).toBe("Your offer");
  });

  it("asks about the yes that came since the page was opened, and not about an offer that waits", async () => {
    const { page, server, offerId } = await openAsked({ offer: eur("15000") });
    await run(server.world, sam, { kind: "accept_offer", offerId, terms });
    await press(page, "Take it back");
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(mine(page).textContent).toContain("The seller accepted your offer of EUR 150.00.");
    expect(focused()).toBe("Your offer");
    expect(server.sent).toEqual([]);
  });

  it("says after a yes that the sale would be off", async () => {
    const { page, latest } = await openAsked({ offer: eur("15000"), prepare: ({ server: { world }, offerId }) => run(world, sam, { kind: "accept_offer", offerId, terms }) });
    expect(mine(page).textContent).toContain("The seller accepted your offer of EUR 150.00.");
    expect(named(page, "Make another offer")).toBeUndefined();
    expect(primaries(page)).toEqual(["Open the chat"]);
    await press(page, "Take it back");
    expect(dialog().textContent).toContain("The sale is off then, and they can sell the bottle to somebody else. They get a notice that you took it back, but not why, so write to them yourself.");
    await press(dialog(), "Take it back");
    expect((await latest())?.state).toBe("withdrawn");
  });

  it("promises no other buyer when the bottle is gone", async () => {
    const { page } = await openAsked({ offer: eur("15000"), prepare: async ({ server: { world }, offerId, bottleId }) => {
      await run(world, sam, { kind: "accept_offer", offerId, terms });
      await world.useBottle(bottleId);
    } });
    await press(page, "Take it back");
    expect(dialog().textContent).toContain("The sale is off then. They get a notice that you took it back, but not why, so write to them yourself.");
    expect(dialog().textContent).not.toContain("somebody else");
  });

  it("takes the question away when the seller answers in the meantime, and never changes it under a finger", async () => {
    const { page, server, offerId } = await openAsked({ offer: eur("15000") });
    await press(page, "Take it back");
    expect(dialog().textContent).toContain("The seller can’t accept it any more.");
    await run(server.world, sam, { kind: "accept_offer", offerId, terms });
    await back();
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(focused()).toBe("Your offer");
    expect(server.sent).toEqual([]);
    await press(page, "Take it back");
    expect(dialog().textContent).toContain("The seller said yes to it.");
  });

  it("holds the question while the answer is on its way", async () => {
    const { page, server } = await openAsked({ offer: eur("15000") });
    await press(page, "Take it back");
    const { answer, come } = later();
    server.next = [answer];
    await press(dialog(), "Take it back");
    expect([...dialog().querySelectorAll("button")].filter((button) => !button.disabled && button.getAttribute("aria-disabled") !== "true")).toEqual([]);
    await come(null);
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });

  it("says that it's done, with no button for it, when it can't be read again", async () => {
    const { page, server } = await openAsked({ offer: eur("15000") });
    await press(page, "Take it back");
    server.nextRead = ["lost", "lost"];
    await press(dialog(), "Take it back");
    expect(mine(page).textContent).toContain("Done.");
    expect(named(page, "Take it back")).toBeUndefined();
    await back();
    expect(mine(page).textContent).toContain("You took back your offer of EUR 150.00.");
    expect(mine(page).textContent).not.toContain("Done.");
  });

  it("drops the doubt once the page shows that it was taken back", async () => {
    const { page, server } = await openAsked({ offer: eur("15000") });
    await press(page, "Take it back");
    server.next = ["saved but lost"];
    server.nextRead = ["lost", "lost"];
    await press(dialog(), "Take it back");
    expect(alertOf(mine(page))).toBeTruthy();
    await back();
    expect(alertOf(mine(page))).toBeUndefined();
    expect(mine(page).textContent).toContain("You took back your offer of EUR 150.00.");
  });

  it("keeps the doubt when the seller said yes before the answer got lost", async () => {
    const { page, server, offerId } = await openAsked({ offer: eur("15000") });
    await press(page, "Take it back");
    const { answer, come } = later<"lost">();
    server.next = [answer];
    await press(dialog(), "Take it back");
    await run(server.world, sam, { kind: "accept_offer", offerId, terms });
    await back();
    await come("lost");
    expect(mine(page).textContent).toContain("The seller accepted your offer of EUR 150.00.");
    expect(alertOf(mine(page))).toContain("we don’t know if this was saved");
    expect(named(page, "Take it back")).toBeDefined();
  });

  it("drops the doubt when the seller says yes after the answer got lost, because an offer that was taken back can't get one", async () => {
    const { page, server, offerId } = await openAsked({ offer: eur("15000") });
    await press(page, "Take it back");
    server.next = ["lost"];
    await press(dialog(), "Take it back");
    expect(alertOf(mine(page))).toContain("We didn’t get a clear answer");
    await run(server.world, sam, { kind: "accept_offer", offerId, terms });
    await back();
    expect(mine(page).textContent).toContain("The seller accepted your offer of EUR 150.00.");
    expect(alertOf(mine(page))).toBeUndefined();
  });

  it("drops the doubt once nothing can be taken back any more", async () => {
    const { page, server, listingId } = await openAsked({ offer: eur("15000"), prepare: ({ server: { world }, offerId }) => run(world, sam, { kind: "accept_offer", offerId, terms }) });
    server.next = ["lost"];
    await press(page, "Take it back");
    await press(dialog(), "Take it back");
    expect(alertOf(mine(page))).toBeTruthy();
    await run(server.world, sam, { kind: "end_listing", listingId, outcome: "finished" });
    await back();
    expect(mine(page).textContent).toContain("and says that the sale is done.");
    expect(alertOf(page)).toBeUndefined();
  });

  it("leads to one's own questions when the listing can't be opened any more after a step", async () => {
    const { page, server, listingId, latest } = await openAsked({ offer: eur("15000") });
    await server.world.hide("listing", listingId);
    await back();
    expect(ways(page)).toEqual(["See all listings"]);
    await server.world.hide("listing", listingId, false);
    await back();
    await press(page, "Take it back");
    await server.world.hide("listing", listingId);
    await press(dialog(), "Take it back");
    expect((await latest())?.state).toBe("withdrawn");
    expect(page.textContent).toContain("Your questions show what became of it.");
    expect(ways(page)).toEqual(["See all your questions"]);
  });

  it("leads to the listings when an offer was refused because the listing is gone", async () => {
    const { page, server, listingId } = await openAsked();
    await write(page, "150");
    await server.world.hide("listing", listingId);
    await press(page, "Send offer");
    expect(ways(page)).toEqual(["See all listings", "Drop what I typed"]);
  });

  it("leads to the listings when only a question was open as the listing went", async () => {
    const { page, server, listingId } = await openAsked({ offer: eur("15000") });
    await press(page, "Take it back");
    await press(dialog(), "Not now");
    await server.world.hide("listing", listingId);
    await back();
    expect(ways(page)).toEqual(["See all listings"]);
  });

  it.each(["before", "after"])("goes on at the offer when a read takes the button away that has the focus, %s the listing is read", async (when) => {
    const { page, server, offerId } = await openAsked({ offer: eur("15000") });
    named(page, "Take it back").focus();
    await run(server.world, sam, { kind: "decline_offer", offerId });
    const { answer, come } = later();
    server.nextRead = when === "after" ? [answer] : [];
    await back();
    await come(null);
    expect(focused()).toBe("Your offer");
  });

  it("keeps no refusal of the offer before beside a new one", async () => {
    const { page, server } = await openAsked({ offer: eur("15000") });
    await press(page, "Take it back");
    server.next = [refusal("MARKET_OFFER_SETTLED")];
    await press(dialog(), "Take it back");
    expect(alertOf(mine(page))).toBeTruthy();
    await write(page, "160", "Make another offer");
    await press(page, "Send offer");
    expect(mine(page).textContent).toContain("Sent. You offered EUR 160.00");
    expect(alertOf(mine(page))).toBeUndefined();
  });

  it.each([
    ["finished", "The seller accepted your offer of EUR 150.00, and says that the sale is done."],
    ["taken_down", "Your offer of EUR 150.00 is closed, so the seller can’t accept it any more."],
  ] as const)("can't be changed any more once the listing has ended as %s", async (outcome, words) => {
    const { page } = await openAsked({ offer: eur("15000"), prepare: async ({ server: { world }, listingId, offerId }) => {
      await run(world, sam, { kind: "accept_offer", offerId, terms });
      await run(world, sam, { kind: "end_listing", listingId, outcome });
    } });
    expect(mine(page).textContent).toContain(words);
    expect(mine(page).querySelector("button")).toBeNull();
  });

  it("can be taken back from the list when the listing opens no more", async () => {
    const { server, listingId, latest } = await openAsked({ offer: eur("15000") });
    await cleanup();
    await server.world.hide("listing", listingId);
    const page = await mount(<MyQuestions />);
    await settle();
    expect(page.textContent).toContain("You can’t see this listing now.");
    expect(named(page, "Take it back").getAttribute("aria-label")).toBe("Take it back, asked on December 26, 2026, EUR 150.00");
    await press(page, "Take it back");
    expect(dialog().textContent).toContain("The seller can’t accept it any more.");
    await press(dialog(), "Take it back");
    expect((await latest())?.state).toBe("withdrawn");
    expect(page.textContent).toContain("You took back your offer of EUR 150.00.");
    expect(document.activeElement?.textContent).toBe("You took back your offer of EUR 150.00.");
  });
});

it("says in the list what became of the sale, and lets nobody take back what is done", async () => {
  const { server, listingId } = await openAsked({ offer: eur("15000"), prepare: ({ server: { world }, offerId }) => run(world, sam, { kind: "accept_offer", offerId, terms }) });
  await cleanup();
  const page = await show(<MyQuestions />);
  await press(page, "Take it back");
  expect(dialog().textContent).toContain("can sell the bottle to somebody else");
  await press(dialog(), "Not now");
  await run(server.world, sam, { kind: "end_listing", listingId, outcome: "finished" });
  await back();
  expect(page.textContent).toContain("and says that the sale is done.");
  expect(named(page, "Take it back")).toBeUndefined();
});

it("says in the list that the year was corrected after the yes", async () => {
  await openAsked({ offer: eur("15000"), prepare: async ({ server: { world }, offerId, bottleId }) => {
    await run(world, sam, { kind: "accept_offer", offerId, terms });
    await world.correctYear(bottleId, { ...terrasses, editionId: uuid(702), vintage: 2003 });
  } });
  await cleanup();
  expect((await show(<MyQuestions />)).textContent).toContain("The seller accepted your offer of EUR 150.00. After that they corrected the year of the wine.");
});

it("promises nothing about a listing that the buyer can't see", async () => {
  const { server, listingId } = await openAsked({ offer: eur("15000"), prepare: ({ server: { world }, offerId }) => run(world, sam, { kind: "accept_offer", offerId, terms }) });
  await cleanup();
  await server.world.hide("listing", listingId);
  const page = await mount(<MyQuestions />);
  await settle();
  await press(page, "Take it back");
  expect(dialog().textContent).toContain("If they haven’t ended the listing, the sale is off then. They may get no notice of it, so write to them yourself.");
  expect(dialog().textContent).not.toContain("somebody else");
});
