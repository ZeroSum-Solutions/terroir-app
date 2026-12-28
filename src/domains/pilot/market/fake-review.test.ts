import { beforeEach, describe, expect, it } from "vitest";

import { createMarketWorld, type MarketWorld } from "./fake";
import { euros, hands, refused, terms, uuid, wine, type Hands } from "./fixtures.test-helper";

/** What a page may not do with something that changed after it was opened, and who is gone for the others. */
describe("Market in memory, when things move under a page", () => {
  let world: MarketWorld;
  let [sam, bea, cal]: Hands[] = [];
  const someone = async (name: string) => { const { accountId, memberId } = await world.addMember(name); return hands(world, accountId, memberId); };
  beforeEach(async () => {
    world = createMarketWorld();
    [sam, bea, cal] = [await someone("Sam"), await someone("Bea"), await someone("Cal")];
  });
  /** Sam lists a bottle, and Bea and Cal offer on it. */
  async function bidding() {
    const page = wine(), { bottleId } = await world.addBottle(sam.accountId, { wine: page }), listingId = await sam.list(bottleId);
    const [fromBea, fromCal] = [await bea.ask(listingId), await cal.ask(listingId)];
    return { page, listingId, fromBea, fromCal, beas: await bea.offer(fromBea) };
  }

  it("lists a bottle only as the wine and vintage that its page showed", async () => {
    const page = wine(), { bottleId } = await world.addBottle(sam.accountId, { wine: page });
    for (const other of [{ wineId: uuid(), editionId: page.editionId }, { wineId: page.wineId, editionId: uuid() }, { wineId: page.wineId, editionId: null }]) {
      await refused(sam.list(bottleId, { wine: other }), "MARKET_LISTING_CHANGED");
    }
    expect(await bea.browse()).toEqual([]);
    expect(await bea.browse()).not.toContain(await sam.list(bottleId, { wine: { wineId: page.wineId, editionId: page.editionId } }));
  });

  it("never lets an old tab end or call off a newer agreement", async () => {
    const { listingId, fromCal, beas } = await bidding();
    await sam.accept(beas);
    await bea.run({ kind: "withdraw_offer", offerId: beas });
    const cals = await cal.offer(fromCal);
    await sam.accept(cals);
    for (const seen of [beas, null]) {
      for (const outcome of ["finished", "taken_down"] as const) await refused(sam.run({ kind: "end_listing", listingId, outcome, acceptedOfferId: seen }), "MARKET_NOT_NOW");
    }
    await refused(sam.run({ kind: "reopen_listing", listingId, acceptedOfferId: beas }), "MARKET_NOT_NOW");
    expect((await sam.read({ view: "listing", id: listingId })).own?.acceptedOfferId).toBe(cals);
    expect(await cal.offerState(fromCal)).toBe("accepted");
    await sam.run({ kind: "end_listing", listingId, outcome: "finished", acceptedOfferId: cals });
  });

  it("takes no question, offer or yes about a wine whose page is hidden, but every way out", async () => {
    const { page, listingId, fromBea, beas } = await bidding();
    await world.hide("wine_page", page.wineId);
    await refused((await someone("Dan")).ask(listingId), "MARKET_NOT_NOW");
    await refused(bea.run({ kind: "make_offer", enquiryId: fromBea, seenVersion: 1, price: euros(90), terms }), "MARKET_NOT_NOW");
    await refused(sam.accept(beas), "MARKET_NOT_NOW");
    await bea.run({ kind: "withdraw_offer", offerId: beas });
    await sam.end(listingId);
  });

  it.each(["open", "agreed", "bottle_gone"])("hides a listing (%s) of an account that was turned off, also from who asked about it", async (state) => {
    const { listingId, beas } = await bidding();
    if (state === "agreed") await sam.accept(beas);
    if (state === "bottle_gone") await world.useBottle((await sam.read({ view: "listing", id: listingId })).own!.bottleId);
    expect(await bea.state(listingId)).toBe(state);
    await world.set(sam.accountId, { turnedOff: true });
    await refused(bea.state(listingId), "MARKET_NOT_FOUND");
    expect((await bea.read({ view: "enquiries", side: "buying" })).rows[0].listing).toBeNull();
  });
});
