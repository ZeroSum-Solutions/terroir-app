import { beforeEach, describe, expect, it } from "vitest";

import { createMarketWorld, type MarketWorld } from "./fake";
import type { SharedEntry, Wine } from "./fake-store";
import {
  MARKET_HOURLY_ALLOWANCES, MARKET_NOTICES, MARKET_PAGE, MARKET_TERMS, MARKET_VIEWS, marketRequestSchema, marketResultSchema, matchesMarketResult,
  type MarketCommand, type MarketQuery, type MarketRead, type MarketRefusalCode, type MarketResult, type Price,
} from "./port";

type Command<K extends MarketCommand["kind"]> = Extract<MarketCommand, { kind: K }>;
const nobody = "00000000-0000-4000-8000-000000000000";
const uuid = () => crypto.randomUUID() as string;
const euros = (whole: number): Price => ({ amountMinor: `${whole}00`, currency: "EUR" });
const wine = (name = "Les Terrasses"): Wine => ({ wineId: uuid(), editionId: uuid(), producer: "Clos Exemple", name, vintage: 2019, style: "red" });
const received: SharedEntry = { kind: "added", source: "receipt", when: "2026-03-01", words: null, confidence: null };
const claim: SharedEntry = { kind: "bought", source: "paper", when: "2019", words: "From the estate, by the case.", confidence: "sure" };
const terms = MARKET_TERMS.version;

/** One account's hands on the port. Every answer must fit its schema and prove its request. A refusal is thrown as its code. */
function hands(world: MarketWorld, accountId: string | null, memberId = "") {
  const port = world.reader(accountId);
  async function run(command: MarketCommand, operationKey = uuid()): Promise<MarketResult> {
    const request = marketRequestSchema.parse({ version: 1, accountId: accountId ?? nobody, operationKey, command });
    const answer = await port.run(request);
    if (!answer.ok) throw new Error(answer.refusal);
    expect(matchesMarketResult(request, marketResultSchema.parse(answer.value))).toBe(true);
    return answer.value;
  }
  async function read<Q extends MarketQuery>(query: Q): Promise<MarketRead<Q["view"]>> {
    const answer = await port.read(query);
    if (!answer.ok) throw new Error(answer.refusal);
    expect(MARKET_VIEWS[query.view].parse(answer.value)).toEqual(answer.value);
    return answer.value;
  }
  const idOf = async (command: MarketCommand, name: "listingId" | "enquiryId" | "offerId") => (await run(command) as unknown as Record<string, string>)[name];
  return {
    accountId: accountId ?? nobody, memberId, run, read,
    list: (bottleId: string, change: Partial<Command<"create_listing">> = {}) =>
      idOf({ kind: "create_listing", bottleId, price: euros(180), note: "Kept lying down.", historyIds: [], ...change }, "listingId"),
    ask: (listingId: string, words = "Is it still there?") => idOf({ kind: "enquire", listingId, words }, "enquiryId"),
    answer: async (enquiryId: string) => (await run({ kind: "answer_enquiry", enquiryId }) as Extract<MarketResult, { kind: "answer_enquiry" }>).chatId,
    offer: (enquiryId: string, price = euros(150), seenVersion = 1) => idOf({ kind: "make_offer", enquiryId, seenVersion, price, terms }, "offerId"),
    accept: (offerId: string) => run({ kind: "accept_offer", offerId, terms }),
    change: (listingId: string, seenVersion: number, change: Partial<Command<"change_listing">> = {}) =>
      run({ kind: "change_listing", listingId, seenVersion, price: euros(180), note: "Kept lying down.", historyIds: [], ...change }),
    end: (listingId: string, outcome: "finished" | "taken_down" = "taken_down") => run({ kind: "end_listing", listingId, outcome }),
    state: async (id: string) => (await read({ view: "listing", id })).state,
    offerState: async (enquiryId: string) => (await read({ view: "enquiry", id: enquiryId })).offer?.state,
    browse: async (query: { wineId?: string; sellerId?: string } = {}) => (await read({ view: "browse", ...query })).rows.map(({ listingId }) => listingId),
  };
}
type Hands = ReturnType<typeof hands>;
const refused = (work: Promise<unknown>, code: MarketRefusalCode) => expect(work).rejects.toThrow(new Error(code));

/** The rules of `port.ts`. The real adapter's live test runs the same ones on the local database, so they ask for nothing else. */
function marketRules(createWorld: () => MarketWorld | Promise<MarketWorld>) {
  let world: MarketWorld;
  let [sam, bea, cal]: Hands[] = [];
  const someone = async (name: string) => { const { accountId, memberId } = await world.addMember(name); return hands(world, accountId, memberId); };
  const bottleOf = async (owner: Hands, bottle: Partial<Parameters<MarketWorld["addBottle"]>[1]> = {}) => world.addBottle(owner.accountId, { wine: wine(), ...bottle });
  /** Sam lists a bottle; Bea and Cal ask about it. */
  async function talk() {
    const { bottleId } = await bottleOf(sam);
    const listingId = await sam.list(bottleId);
    return { bottleId, listingId, fromBea: await bea.ask(listingId), fromCal: await cal.ask(listingId) };
  }
  /** The same, with an offer from each. */
  async function bidding() {
    const all = await talk();
    return { ...all, beas: await bea.offer(all.fromBea), cals: await cal.offer(all.fromCal, euros(160)) };
  }
  const ids = ({ rows }: { rows: { enquiryId?: string; listingId: string }[] }) => rows.map((row) => row.enquiryId ?? row.listingId);
  const told = async (person: Hands) => (await world.notices(person.accountId)).map(({ kind }) => kind);

  beforeEach(async () => {
    world = await createWorld();
    [sam, bea, cal] = [await someone("Sam"), await someone("Bea"), await someone("Cal")];
  });

  describe("listing a bottle", () => {
    it("shows other members the wine, the seller's words and the chosen history, and only the seller the rest", async () => {
      const page = wine();
      const { bottleId, entryIds } = await bottleOf(sam, { wine: page, sizeMl: 1500, history: [received, claim] });
      const listingId = await sam.list(bottleId, { historyIds: [entryIds[1]] });
      const seen = await bea.read({ view: "listing", id: listingId });
      expect(seen).toMatchObject({
        wine: page, sizeMl: 1500, price: euros(180), note: "Kept lying down.", history: [claim], state: "open", bottleGone: false, own: null, enquiryId: null,
        seller: { state: "member", memberId: sam.memberId, displayName: "Sam" }, listingVersion: 1,
      });
      expect(JSON.stringify(seen)).not.toContain(bottleId);
      expect(JSON.stringify(seen)).not.toContain(entryIds[1]);
      expect((await sam.read({ view: "listing", id: listingId })).own).toEqual({ bottleId, hidden: false, outcome: null, enquiries: 0, waitingOffers: 0, historyIds: [entryIds[1]] });
      expect(await bea.browse()).toEqual([listingId]);
    });

    it("keeps a fixed copy of the history, in the history's order, until the seller saves again", async () => {
      const { bottleId, entryIds } = await bottleOf(sam, { history: [claim, received] });
      const listingId = await sam.list(bottleId, { historyIds: [entryIds[1], entryIds[0]] });
      await world.dropEntry(entryIds[0]);
      expect((await bea.read({ view: "listing", id: listingId })).history).toEqual([claim, received]);
      await refused(sam.change(listingId, 1, { historyIds: [entryIds[0]] }), "MARKET_HISTORY_CHANGED");
      await sam.change(listingId, 1, { historyIds: [entryIds[1]] });
      expect((await bea.read({ view: "listing", id: listingId })).history).toEqual([received]);
    });

    it("takes only the seller's own sealed bottle with a linked wine, once at a time", async () => {
      const [mine, theirs, unlinked, opened] = [await bottleOf(sam), await bottleOf(bea), await bottleOf(sam, { wine: null }), await bottleOf(sam)];
      await world.useBottle(opened.bottleId);
      await refused(sam.list(theirs.bottleId), "MARKET_NOT_FOUND");
      await refused(sam.list(uuid()), "MARKET_NOT_FOUND");
      await refused(sam.list(opened.bottleId), "MARKET_BOTTLE_GONE");
      await refused(sam.list(unlinked.bottleId), "MARKET_WINE_NEEDED");
      await refused(sam.list(mine.bottleId, { historyIds: [uuid()] }), "MARKET_HISTORY_CHANGED");
      const listingId = await sam.list(mine.bottleId);
      await refused(sam.list(mine.bottleId), "MARKET_BOTTLE_LISTED");
      await sam.end(listingId);
      expect(await sam.list(mine.bottleId)).not.toBe(listingId);
    });

    it("gives the first refusal that holds, and counts an expired or a hidden listing as the bottle's one", async () => {
      const [opened, listed, unlinked] = [await bottleOf(sam), await bottleOf(sam), await bottleOf(sam, { wine: null })];
      const wrong = { historyIds: [uuid()] };
      const [first, second] = [await sam.list(opened.bottleId), await sam.list(listed.bottleId)];
      await world.linkWine(listed.bottleId, null);
      await refused(sam.list(listed.bottleId, wrong), "MARKET_BOTTLE_LISTED");
      await refused(sam.list(unlinked.bottleId, wrong), "MARKET_WINE_NEEDED");
      await world.expire(first);
      await refused(sam.list(opened.bottleId), "MARKET_BOTTLE_LISTED");
      await world.useBottle(opened.bottleId);
      await refused(sam.list(opened.bottleId), "MARKET_BOTTLE_GONE");
      expect(await sam.state(first)).toBe("bottle_gone");
      await refused(sam.change(first, 1), "MARKET_NOT_NOW");
      await world.hide("listing", second);
      await refused(sam.list(listed.bottleId), "MARKET_BOTTLE_LISTED");
      expect(await sam.read({ view: "bottle", id: listed.bottleId })).toMatchObject({ state: "listed", wine: null, listingId: second });
      expect(await sam.read({ view: "bottle", id: opened.bottleId })).toMatchObject({ state: "bottle_gone", listingId: null });
    });

    it("says what a bottle would be listed as, to its owner alone", async () => {
      const [ready, unlinked, opened, page] = [await bottleOf(sam), await bottleOf(sam, { wine: null }), await bottleOf(sam), wine()];
      await world.linkWine(ready.bottleId, page);
      await world.useBottle(opened.bottleId);
      expect(await sam.read({ view: "bottle", id: ready.bottleId })).toMatchObject({ state: "ready", wine: page, listingId: null });
      expect(await sam.read({ view: "bottle", id: unlinked.bottleId })).toMatchObject({ state: "wine_needed", wine: null });
      expect(await sam.read({ view: "bottle", id: opened.bottleId })).toMatchObject({ state: "bottle_gone" });
      const listingId = await sam.list(ready.bottleId);
      expect(await sam.read({ view: "bottle", id: ready.bottleId })).toMatchObject({ state: "listed", listingId });
      await refused(bea.read({ view: "bottle", id: ready.bottleId }), "MARKET_NOT_FOUND");
    });

    it("tells the owner before they list when the wine page lacks the bottle's vintage", async () => {
      const page = { ...wine(), editionId: null, vintage: null };
      const { bottleId } = await bottleOf(sam, { wine: page, vintageMissing: true, sizeMl: 1500 });
      expect(await sam.read({ view: "bottle", id: bottleId })).toMatchObject({ state: "ready", vintageMissing: true, sizeMl: 1500 });
      await world.hide("wine_page", page.wineId);
      expect(await sam.read({ view: "bottle", id: bottleId })).toMatchObject({ state: "wine_needed", wine: null, vintageMissing: false });
      await world.linkWine(bottleId, wine());
      expect(await sam.read({ view: "bottle", id: bottleId })).toMatchObject({ state: "ready", vintageMissing: false });
    });

    it("changes a listing only as it was seen, and takes the bottle's wine anew", async () => {
      const { bottleId } = await bottleOf(sam);
      const listingId = await sam.list(bottleId);
      const [other, before] = [wine("Another wine"), (await bea.read({ view: "listing", id: listingId })).listedAt];
      await world.linkWine(bottleId, other);
      expect(await sam.change(listingId, 1)).toMatchObject({ listingVersion: 2 });
      expect(await bea.read({ view: "listing", id: listingId })).toMatchObject({ wine: other, listedAt: before });
      await refused(sam.change(listingId, 1, { note: "Old page" }), "MARKET_LISTING_CHANGED");
      await refused(bea.change(listingId, 2), "MARKET_NOT_FOUND");
      expect(await sam.change(listingId, 2)).toMatchObject({ listingVersion: 2 });
      await world.linkWine(bottleId, { ...other, name: "The same page under a corrected name" });
      expect(await sam.change(listingId, 2)).toMatchObject({ listingVersion: 2 });
      await world.linkWine(bottleId, null);
      await refused(sam.change(listingId, 2), "MARKET_WINE_NEEDED");
      const lacking = wine("A page without the year");
      await world.linkWine(bottleId, { ...lacking, editionId: null, vintage: null }, true);
      expect(await sam.read({ view: "bottle", id: bottleId })).toMatchObject({ vintageMissing: true });
      expect(await sam.change(listingId, 2)).toMatchObject({ listingVersion: 3 });
      await world.linkWine(bottleId, lacking);
      expect(await sam.change(listingId, 3)).toMatchObject({ listingVersion: 4 });
    });
  });

  it("counts every change that readers can see, closes the offers on what was there before, and starts the days again", async () => {
    const { bottleId, entryIds } = await bottleOf(sam, { history: [received, claim] });
    const listingId = await sam.list(bottleId);
    const fromBea = await bea.ask(listingId);
    const now: Partial<Command<"change_listing">> = {};
    let version = 1;
    for (const change of [{ note: "New words" }, { historyIds: [entryIds[1]] }, { price: null }, { note: null }]) {
      await bea.offer(fromBea, euros(150), version);
      await world.expire(listingId);
      Object.assign(now, change);
      expect(await sam.change(listingId, version, now)).toMatchObject({ listingVersion: version += 1 });
      expect(await bea.offerState(fromBea)).toBe("closed");
      expect(await sam.read({ view: "listing", id: listingId })).toMatchObject({ state: "open", listingVersion: version });
    }
    expect((await sam.read({ view: "listing", id: listingId })).own?.historyIds).toEqual([entryIds[1]]);
  });

  describe("finding listings", () => {
    it("filters by wine and seller, newest first, and leaves out people the reader muted unless asked for", async () => {
      const page = wine();
      const first = await sam.list((await bottleOf(sam, { wine: page })).bottleId);
      const second = await bea.list((await bottleOf(bea, { wine: page })).bottleId);
      const third = await sam.list((await bottleOf(sam)).bottleId);
      expect(await cal.browse()).toEqual([third, second, first]);
      expect(await cal.browse({ wineId: page.wineId })).toEqual([second, first]);
      expect(await cal.browse({ sellerId: sam.memberId })).toEqual([third, first]);
      expect(await cal.browse({ sellerId: sam.memberId, wineId: page.wineId })).toEqual([first]);
      await sam.change(first, 1, { note: "New words" });
      expect(await cal.browse()).toEqual([third, second, first]);
      await world.mute(cal.accountId, sam.accountId);
      expect(await cal.browse()).toEqual([second]);
      expect(await cal.browse({ sellerId: sam.memberId })).toEqual([third, first]);
      expect(await cal.state(first)).toBe("open");
    });

    it("shows everyone only their own lists", async () => {
      const { listingId, fromBea } = await talk();
      const second = await sam.list((await bottleOf(sam)).bottleId);
      const onSecond = await bea.ask(second);
      await world.expire(listingId);
      expect(ids(await bea.read({ view: "mine" }))).toEqual([]);
      expect(ids(await sam.read({ view: "mine" }))).toEqual([second, listingId]);
      expect(ids(await sam.read({ view: "enquiries", side: "buying" }))).toEqual([]);
      expect(ids(await sam.read({ view: "enquiries", side: "selling", listingId: second }))).toEqual([onSecond]);
      expect(ids(await bea.read({ view: "enquiries", side: "buying", listingId: second }))).toEqual([onSecond]);
      for (const id of [second, uuid()]) expect(ids(await cal.read({ view: "enquiries", side: "selling", listingId: id }))).toEqual([]);
      expect(ids(await bea.read({ view: "enquiries", side: "buying" }))).toEqual([onSecond, fromBea]);
      expect(await sam.browse()).toEqual([second]);
    });

    it("pages enquiries without losing or repeating one, also when a new one lands in between", async () => {
      const buyers = [bea, cal, await someone("Dan")];
      const listed: string[] = [];
      const asked: string[] = [];
      for (let index = 0; index * buyers.length <= MARKET_PAGE; index += 1) listed.push(await sam.list((await bottleOf(sam)).bottleId));
      for (const listingId of listed) for (const buyer of buyers) asked.unshift(await buyer.ask(listingId));
      const one = await sam.read({ view: "enquiries", side: "selling" });
      await (await someone("Eve")).ask(listed[0]);
      const two = await sam.read({ view: "enquiries", side: "selling", after: one.next! });
      expect([...ids(one), ...ids(two)]).toEqual(asked);
      expect(two.next).toBeNull();
    });

    it("pages without losing or repeating a listing", async () => {
      const listed: string[] = [];
      const sellers = [sam, bea, cal];
      for (let index = 0; index < MARKET_PAGE + 3; index += 1) listed.unshift(await sellers[index % 3].list((await bottleOf(sellers[index % 3])).bottleId));
      const dan = await someone("Dan");
      const one = await dan.read({ view: "browse" });
      await dan.list((await bottleOf(dan)).bottleId);
      const two = await dan.read({ view: "browse", after: one.next! });
      expect([...one.rows, ...two.rows].map(({ listingId }) => listingId)).toEqual(listed);
      expect([one.rows.length, two.rows.length, two.next]).toEqual([MARKET_PAGE, 3, null]);
      await refused(dan.read({ view: "browse", after: "page two" }), "MARKET_REQUEST_INVALID");
    });

    it("leaves a listing out while its wine page is hidden, and shows it without the name to those who open it", async () => {
      const page = wine();
      const { bottleId } = await bottleOf(sam, { wine: page });
      const listingId = await sam.list(bottleId);
      await world.hide("wine_page", page.wineId);
      expect(await bea.browse()).toEqual([]);
      expect(await bea.read({ view: "listing", id: listingId })).toMatchObject({ wine: null, state: "open" });
      await refused(sam.change(listingId, 1), "MARKET_WINE_NEEDED");
      await world.hide("wine_page", page.wineId, false);
      expect(await bea.browse()).toEqual([listingId]);
    });
  });

  describe("asking", () => {
    it("reaches the seller alone, once for each buyer", async () => {
      const { listingId, fromBea } = await talk();
      expect((await sam.read({ view: "enquiries", side: "selling", listingId })).rows).toMatchObject([
        { side: "selling", buyer: { displayName: "Cal" }, listing: { listingId }, offer: null }, { enquiryId: fromBea, buyer: { displayName: "Bea" }, words: "Is it still there?" },
      ]);
      expect((await bea.read({ view: "enquiries", side: "buying" })).rows).toMatchObject([{ enquiryId: fromBea, side: "buying", listing: { seller: { displayName: "Sam" } } }]);
      expect((await bea.read({ view: "listing", id: listingId })).enquiryId).toBe(fromBea);
      await refused(cal.read({ view: "enquiry", id: fromBea }), "MARKET_NOT_FOUND");
      expect((await cal.read({ view: "enquiries", side: "selling", listingId })).rows).toEqual([]);
      await refused(bea.ask(listingId), "MARKET_ENQUIRED");
      await refused(sam.ask(listingId), "MARKET_SELF");
      await refused(bea.ask(uuid()), "MARKET_NOT_FOUND");
      expect(await told(sam)).toEqual(["enquiry_received", "enquiry_received"]);
    });

    it("opens a chat only when the seller answers, and the same one for everything between the two", async () => {
      const { listingId, fromBea, fromCal } = await talk();
      const chatOf = async (person: Hands, id: string) => (await person.read({ view: "enquiry", id })).chatId;
      expect([await chatOf(bea, fromBea), await chatOf(sam, fromBea)]).toEqual([null, null]);
      for (const person of [bea, cal]) await refused(person.answer(fromBea), "MARKET_NOT_FOUND");
      const chatId = await sam.answer(fromBea);
      expect([await chatOf(bea, fromBea), await chatOf(sam, fromBea), await sam.answer(fromBea), await chatOf(cal, fromCal)]).toEqual([chatId, chatId, chatId, null]);
      const offerId = await cal.offer(fromCal);
      expect(await chatOf(cal, fromCal)).toBeNull();
      const accepted = await sam.accept(offerId) as Extract<MarketResult, { kind: "accept_offer" }>;
      expect(accepted.chatId).not.toBe(chatId);
      expect(await chatOf(cal, fromCal)).toBe(accepted.chatId);
      await sam.end(listingId);
      expect(await sam.answer(fromCal)).toBe(accepted.chatId);
      expect((await cal.read({ view: "enquiry", id: fromCal })).listing?.state).toBe("ended");
      const theirs = await bea.list((await bottleOf(bea)).bottleId);
      expect(await bea.answer(await sam.ask(theirs))).toBe(chatId);
    });

    it("opens another chat after one of the two left theirs only for an offer or another enquiry that the buyer made", async () => {
      const { fromBea } = await talk();
      const onAnother = await bea.ask(await sam.list((await bottleOf(sam)).bottleId));
      const first = await sam.answer(fromBea);
      await world.leaveChat(first);
      expect(await sam.answer(fromBea)).toBe(first);
      await sam.accept(await bea.offer(fromBea));
      const { chatId } = await bea.read({ view: "enquiry", id: fromBea });
      expect(chatId).not.toBe(first);
      expect(await sam.answer(fromBea)).toBe(chatId);
      await world.leaveChat(chatId!);
      expect([first, chatId]).not.toContain(await sam.answer(onAnother));
    });

    it("leaves out enquiries of people the seller muted, except on one listing", async () => {
      const { listingId, fromBea, fromCal } = await talk();
      await world.mute(sam.accountId, bea.accountId);
      const ids = async (query: { listingId?: string }) => (await sam.read({ view: "enquiries", side: "selling", ...query })).rows.map(({ enquiryId }) => enquiryId);
      expect(await ids({})).toEqual([fromCal]);
      expect(await ids({ listingId })).toEqual([fromCal, fromBea]);
      expect((await sam.read({ view: "listing", id: listingId })).own?.enquiries).toBe(2);
      await world.mute(bea.accountId, sam.accountId);
      expect((await bea.read({ view: "enquiries", side: "buying" })).rows.map(({ enquiryId }) => enquiryId)).toEqual([fromBea]);
    });

    it("tells the seller nothing of people they muted, who still get told themselves", async () => {
      const { listingId } = await talk();
      const before = await told(sam);
      const dan = await someone("Dan");
      await world.mute(sam.accountId, dan.accountId);
      const offerId = await dan.offer(await dan.ask(listingId));
      expect(await told(sam)).toEqual(before);
      await sam.accept(offerId);
      expect(await told(dan)).toEqual(["offer_accepted"]);
      await dan.run({ kind: "withdraw_offer", offerId });
      expect(await told(sam)).toEqual([...before, "agreement_ended"]);
    });
  });

  describe("offers", () => {
    it("takes the place of the buyer's own waiting offer, and shows the seller the latest", async () => {
      const { listingId, fromBea } = await talk();
      const first = await bea.offer(fromBea, euros(100));
      const second = await bea.offer(fromBea, euros(120));
      expect((await sam.read({ view: "enquiry", id: fromBea })).offer).toMatchObject({ offerId: second, price: euros(120), state: "waiting" });
      expect((await sam.read({ view: "listing", id: listingId })).own).toMatchObject({ enquiries: 2, waitingOffers: 1 });
      await refused(sam.accept(first), "MARKET_OFFER_GONE");
      await sam.run({ kind: "decline_offer", offerId: second });
      expect(await bea.offerState(fromBea)).toBe("declined");
      await refused(bea.run({ kind: "withdraw_offer", offerId: second }), "MARKET_OFFER_GONE");
      expect(await told(bea)).toEqual(["offer_declined"]);
      expect(await told(sam)).toEqual(["enquiry_received", "enquiry_received", "offer_received"]);
    });

    it("is for the listing as it was seen, in its currency and under the wording of today", async () => {
      const { listingId, fromBea, beas } = await bidding();
      const offer = { kind: "make_offer", enquiryId: fromBea, seenVersion: 1, price: euros(150), terms } as const;
      await refused(bea.run({ ...offer, price: { amountMinor: "15000", currency: "USD" } }), "MARKET_REQUEST_INVALID");
      await refused(bea.run({ ...offer, terms: "market-terms-test-0" }), "MARKET_TERMS_CHANGED");
      await refused(sam.run({ kind: "accept_offer", offerId: beas, terms: "market-terms-test-0" }), "MARKET_TERMS_CHANGED");
      await refused(cal.run(offer), "MARKET_NOT_FOUND");
      expect(await bea.offerState(fromBea)).toBe("waiting");
      await sam.change(listingId, 1, { price: null });
      expect(await bea.offerState(fromBea)).toBe("closed");
      expect(await told(bea)).toEqual(["offer_closed"]);
      await refused(sam.accept(beas), "MARKET_OFFER_GONE");
      await refused(bea.offer(fromBea), "MARKET_LISTING_CHANGED");
      const dollars = { amountMinor: "15000", currency: "USD" } as const;
      await bea.run({ ...offer, seenVersion: 2, price: dollars });
      await sam.change(listingId, 2, { price: null });
      expect(await bea.offerState(fromBea)).toBe("waiting");
      await sam.change(listingId, 2, { price: dollars });
      await refused(bea.run({ ...offer, seenVersion: 2, terms: "market-terms-test-0" }), "MARKET_LISTING_CHANGED");
      await refused(bea.run({ ...offer, seenVersion: 3, terms: "market-terms-test-0" }), "MARKET_TERMS_CHANGED");
      await refused(bea.run({ ...offer, seenVersion: 3 }), "MARKET_REQUEST_INVALID");
    });

    it("gives the first refusal that holds", async () => {
      const { listingId, bottleId, fromBea, beas, cals } = await bidding();
      const old = "market-terms-test-0";
      await world.linkWine(bottleId, null);
      await refused(sam.change(listingId, 9), "MARKET_LISTING_CHANGED");
      await refused(bea.run({ kind: "make_offer", enquiryId: fromBea, seenVersion: 9, price: { amountMinor: "100", currency: "USD" }, terms: old }), "MARKET_LISTING_CHANGED");
      await world.expire(listingId);
      await refused(bea.offer(fromBea, euros(1), 9), "MARKET_NOT_NOW");
      await refused(sam.run({ kind: "accept_offer", offerId: beas, terms: old }), "MARKET_NOT_NOW");
      await refused(sam.ask(listingId), "MARKET_SELF");
      await refused(bea.ask(listingId), "MARKET_ENQUIRED");
      await sam.run({ kind: "decline_offer", offerId: cals });
      await refused(sam.run({ kind: "accept_offer", offerId: cals, terms: old }), "MARKET_OFFER_GONE");
      await world.linkWine(bottleId, wine("Another wine"));
      await sam.change(listingId, 1);
      const again = await bea.offer(fromBea, euros(170), 2);
      await sam.accept(again);
      for (const act of [() => sam.accept(again), () => sam.run({ kind: "decline_offer", offerId: again })]) await refused(act(), "MARKET_OFFER_GONE");
      await refused(sam.change(listingId, 9), "MARKET_NOT_NOW");
      await world.hide("listing", listingId);
      await refused(sam.change(listingId, 9), "MARKET_NOT_FOUND");
    });

    it("says when it was made and settled, and can follow one that was declined", async () => {
      const { fromBea } = await talk();
      await sam.run({ kind: "decline_offer", offerId: await bea.offer(fromBea) });
      await sam.accept(await bea.offer(fromBea));
      const { askedAt, offer } = await bea.read({ view: "enquiry", id: fromBea });
      expect(offer!.madeAt > askedAt && offer!.settledAt! > offer!.madeAt).toBe(true);
    });

    it("lets one accepted offer close the others and take the listing off show, also when two are accepted at once", async () => {
      const { listingId, fromBea, fromCal, beas, cals } = await bidding();
      const both = await Promise.allSettled([sam.accept(beas), sam.accept(cals)]);
      // Either may win. The other is told that the offer it named is gone.
      expect(both.flatMap((one) => (one.status === "rejected" ? [(one.reason as Error).message] : []))).toEqual(["MARKET_OFFER_GONE"]);
      expect([await bea.offerState(fromBea), await cal.offerState(fromCal)].sort()).toEqual(["accepted", "closed"]);
      expect([...await told(bea), ...await told(cal)].sort()).toEqual(["offer_accepted", "offer_closed"]);
      expect([await sam.state(listingId), await bea.state(listingId), await cal.state(listingId)]).toEqual(["agreed", "agreed", "agreed"]);
      const dan = await someone("Dan");
      await refused(dan.read({ view: "listing", id: listingId }), "MARKET_NOT_FOUND");
      await refused(dan.ask(listingId), "MARKET_NOT_FOUND");
      expect(await dan.browse()).toEqual([]);
      await refused(cal.offer(fromCal), "MARKET_NOT_NOW");
      await refused(sam.change(listingId, 1), "MARKET_NOT_NOW");
    });

    it("is answered by the seller and taken back by the buyer, and by nobody else", async () => {
      const { beas } = await bidding();
      for (const person of [bea, cal]) {
        await refused(person.accept(beas), "MARKET_NOT_FOUND");
        await refused(person.run({ kind: "decline_offer", offerId: beas }), "MARKET_NOT_FOUND");
      }
      for (const person of [sam, cal]) await refused(person.run({ kind: "withdraw_offer", offerId: beas }), "MARKET_NOT_FOUND");
      await bea.run({ kind: "withdraw_offer", offerId: beas });
      await refused(sam.accept(beas), "MARKET_OFFER_GONE");
    });
  });

  describe("after an agreement", () => {
    it("takes the seller's words and history from everyone when it ends, but for a buyer whose offer stays accepted", async () => {
      const { bottleId, entryIds } = await bottleOf(sam, { history: [claim] });
      const listingId = await sam.list(bottleId, { historyIds: entryIds });
      const [fromBea] = [await bea.ask(listingId), await cal.ask(listingId)];
      const shown = async (person: Hands) => { const { note, history } = await person.read({ view: "listing", id: listingId }); return { note, history }; };
      const [all, nothing] = [{ note: "Kept lying down.", history: [claim] }, { note: null, history: [] }];
      await sam.accept(await bea.offer(fromBea));
      expect([await shown(sam), await shown(bea), await shown(cal)]).toEqual([all, all, all]);
      await sam.end(listingId, "finished");
      expect([await shown(sam), await shown(bea), await shown(cal)]).toEqual([all, all, nothing]);
      const again = await sam.list(bottleId, { historyIds: entryIds });
      const fromBeaAgain = await bea.ask(again);
      await sam.accept(await bea.offer(fromBeaAgain));
      await sam.end(again);
      expect(await bea.read({ view: "listing", id: again })).toMatchObject({ state: "ended", price: euros(180), ...nothing });
    });

    it("ends with the seller's word that the sale is finished, and then nothing changes any more", async () => {
      const { listingId, bottleId, fromBea, beas } = await bidding();
      await refused(sam.end(listingId, "finished"), "MARKET_NOT_NOW");
      await sam.accept(beas);
      await sam.end(listingId, "finished");
      expect((await sam.read({ view: "listing", id: listingId })).own?.outcome).toBe("finished");
      expect([await bea.state(listingId), await bea.offerState(fromBea)]).toEqual(["ended", "accepted"]);
      await refused(bea.run({ kind: "withdraw_offer", offerId: beas }), "MARKET_OFFER_GONE");
      for (const again of [() => sam.end(listingId), () => sam.end(listingId, "finished"), () => sam.run({ kind: "reopen_listing", listingId })]) await refused(again(), "MARKET_NOT_NOW");
      await world.block(bea.accountId, sam.accountId);
      expect(await bea.offerState(fromBea)).toBe("accepted");
      expect(await sam.read({ view: "bottle", id: bottleId })).toMatchObject({ state: "ready" });
    });

    it.each(["seller", "buyer"] as const)("opens again when the %s steps back, and brings no closed offer back", async (who) => {
      const { listingId, fromBea, fromCal, beas } = await bidding();
      await sam.accept(beas);
      if (who === "seller") await sam.run({ kind: "reopen_listing", listingId });
      else await bea.run({ kind: "withdraw_offer", offerId: beas });
      expect(await bea.offerState(fromBea)).toBe(who === "seller" ? "closed" : "withdrawn");
      expect((await told(bea)).at(-1)).toBe(who === "seller" ? "offer_closed" : "offer_accepted");
      expect((await told(sam)).slice(2)).toEqual(["offer_received", "offer_received", ...(who === "seller" ? [] : ["agreement_ended"])]);
      expect(await cal.offerState(fromCal)).toBe("closed");
      expect(await cal.browse()).toEqual([listingId]);
      await cal.offer(fromCal);
    });

    it("shows a listing to everyone again only for a seller who may list, while the seller can always take it down", async () => {
      const { listingId, beas } = await bidding();
      await sam.accept(beas);
      const reopen = () => sam.run({ kind: "reopen_listing", listingId });
      for (const [standing, usual, code] of [
        [{ ageConfirmed: false }, { ageConfirmed: true }, "PEOPLE_AGE_NEEDED"], [{ suspended: true }, { suspended: false }, "SAFETY_SUSPENDED"],
      ] as const) {
        await world.set(sam.accountId, standing);
        await refused(reopen(), code);
        await world.set(sam.accountId, usual);
      }
      await world.switchKind("listing", false);
      await refused(reopen(), "SAFETY_NOT_OPEN");
      await world.switchKind("listing", true);
      await world.hide("listing", listingId);
      await refused(reopen(), "MARKET_NOT_FOUND");
      await refused(bea.run({ kind: "reopen_listing", listingId }), "MARKET_NOT_FOUND");
      await sam.end(listingId);
    });

    it("closes every offer when the seller takes the listing down", async () => {
      const { listingId, fromBea, fromCal, beas } = await bidding();
      await sam.accept(beas);
      await sam.end(listingId);
      expect([await bea.offerState(fromBea), await cal.offerState(fromCal), await bea.state(listingId)]).toEqual(["closed", "closed", "ended"]);
      await refused(bea.end(listingId), "MARKET_NOT_FOUND");
    });
  });

  describe("the bottle and the days", () => {
    it("flags the listing when the bottle is opened, closes the offers and stops new ones", async () => {
      const { listingId, bottleId, fromBea, fromCal } = await bidding();
      await world.useBottle(bottleId);
      expect(await sam.read({ view: "listing", id: listingId })).toMatchObject({ state: "bottle_gone", bottleGone: true });
      expect([await bea.offerState(fromBea), await cal.offerState(fromCal)]).toEqual(["closed", "closed"]);
      expect([(await told(sam)).at(-1), await told(bea)]).toEqual(["listing_flagged", ["offer_closed"]]);
      await refused(bea.offer(fromBea), "MARKET_NOT_NOW");
      await refused(sam.change(listingId, 1), "MARKET_NOT_NOW");
      expect(await cal.browse()).toEqual([]);
      await sam.end(listingId);
    });

    it("keeps an agreement when the bottle is opened, and tells both sides", async () => {
      const { listingId, bottleId, fromBea, beas } = await bidding();
      await sam.accept(beas);
      await world.useBottle(bottleId);
      expect(await bea.read({ view: "enquiry", id: fromBea })).toMatchObject({ offer: { state: "accepted" }, listing: { state: "agreed", bottleGone: true } });
      await refused(sam.run({ kind: "reopen_listing", listingId }), "MARKET_NOT_NOW");
      await bea.run({ kind: "withdraw_offer", offerId: beas });
      expect(await sam.state(listingId)).toBe("bottle_gone");
    });

    it("never tells those who asked what became of the bottle after the listing ended", async () => {
      const { listingId, bottleId } = await bidding();
      await sam.end(listingId);
      const before = [await told(sam), await told(bea)];
      await world.useBottle(bottleId);
      expect(await bea.read({ view: "listing", id: listingId })).toMatchObject({ state: "ended", bottleGone: false });
      expect([await told(sam), await told(bea)]).toEqual(before);
    });

    it("shows the right year at once when its owner corrects it, and closes the offers that wait", async () => {
      const { listingId, bottleId, fromBea, fromCal } = await bidding();
      const before = await bea.read({ view: "listing", id: listingId });
      const right: Wine = { ...before.wine, editionId: uuid(), vintage: 2018 };
      await world.correctYear(bottleId, right);
      expect(await bea.read({ view: "listing", id: listingId })).toEqual({ ...before, wine: right, listingVersion: 2 });
      expect([await bea.offerState(fromBea), await cal.offerState(fromCal), await told(bea)]).toEqual(["closed", "closed", ["offer_closed"]]);
      await refused(bea.offer(fromBea), "MARKET_LISTING_CHANGED");
      await bea.offer(fromBea, euros(150), 2);
      await world.correctYear(bottleId, null);
      expect(await bea.read({ view: "listing", id: listingId })).toMatchObject({ wine: { ...right, editionId: null, vintage: null }, listingVersion: 3 });
      await bea.offer(fromBea, euros(150), 3);
      await world.correctYear(bottleId, { ...right, editionId: null, vintage: null }, true);
      expect([await bea.offerState(fromBea), (await bea.read({ view: "listing", id: listingId })).listingVersion]).toEqual(["waiting", 3]);
    });

    it("keeps an agreement when the year is corrected, and leaves a listing that ended as it was", async () => {
      const { listingId, bottleId, fromBea, beas } = await bidding();
      const right = { ...(await bea.read({ view: "listing", id: listingId })).wine, editionId: uuid(), vintage: 2018 };
      await sam.accept(beas);
      const before = await told(bea);
      await world.correctYear(bottleId, right);
      expect(await bea.read({ view: "enquiry", id: fromBea })).toMatchObject({ offer: { state: "accepted" }, listing: { state: "agreed", wine: right } });
      expect(await told(bea)).toEqual(before);
      await sam.end(listingId, "finished");
      await world.correctYear(bottleId, { ...right, editionId: uuid(), vintage: 2017 });
      expect(await bea.read({ view: "listing", id: listingId })).toMatchObject({ state: "ended", wine: right, listingVersion: 2 });
    });

    it("goes off show when its days are over, until the seller lists it again unchanged", async () => {
      const { listingId, fromBea, beas } = await bidding();
      await world.expire(listingId);
      const dan = await someone("Dan");
      expect([await dan.browse(), await bea.state(listingId)]).toEqual([[], "expired"]);
      await refused(dan.ask(listingId), "MARKET_NOT_FOUND");
      await refused(bea.offer(fromBea), "MARKET_NOT_NOW");
      await refused(sam.accept(beas), "MARKET_NOT_NOW");
      const { expiresAt } = await bea.read({ view: "listing", id: listingId });
      expect(await sam.change(listingId, 1)).toMatchObject({ listingVersion: 1 });
      expect((await bea.read({ view: "listing", id: listingId })).expiresAt > expiresAt).toBe(true);
      expect(await dan.browse()).toEqual([listingId]);
      await sam.accept(beas);
      await world.expire(listingId);
      expect(await bea.state(listingId)).toBe("agreed");
      await sam.run({ kind: "reopen_listing", listingId });
      expect(await bea.state(listingId)).toBe("expired");
    });
  });

  describe("people who block, leave or may not act", () => {
    it.each(["buyer", "seller"] as const)("closes everything between the two when the %s blocks, tells nobody, and brings no offer back", async (who) => {
      const { listingId, fromBea, fromCal, beas } = await bidding();
      await sam.accept(beas);
      const before = [await told(sam), await told(bea)];
      const [by, of] = who === "buyer" ? [bea, sam] : [sam, bea];
      await world.block(by.accountId, of.accountId);
      expect(await bea.browse()).toEqual([]);
      await refused(bea.read({ view: "listing", id: listingId }), "MARKET_NOT_FOUND");
      expect(await bea.read({ view: "enquiry", id: fromBea })).toMatchObject({ listing: null, words: "Is it still there?", offer: { state: "closed" } });
      await refused(sam.read({ view: "enquiry", id: fromBea }), "MARKET_NOT_FOUND");
      expect((await sam.read({ view: "enquiries", side: "selling" })).rows.map(({ enquiryId }) => enquiryId)).toEqual([fromCal]);
      expect(await sam.read({ view: "listing", id: listingId })).toMatchObject({ state: "open", own: { enquiries: 1, waitingOffers: 0 } });
      await refused(bea.offer(fromBea), "MARKET_NOT_FOUND");
      expect([await told(sam), await told(bea)]).toEqual(before);
      const other = await sam.list((await bottleOf(sam)).bottleId);
      await refused(bea.ask(other), "MARKET_NOT_FOUND");
      await world.unblock(by.accountId, of.accountId);
      expect([await bea.offerState(fromBea), await sam.offerState(fromBea)]).toEqual(["closed", "closed"]);
      await bea.offer(fromBea);
    });

    it("closes a waiting offer with a block, so neither side can act on it, and leaves other buyers' offers alone", async () => {
      const { fromBea, beas, fromCal } = await bidding();
      await world.block(bea.accountId, sam.accountId);
      expect(await told(bea)).toEqual([]);
      await refused(sam.answer(fromBea), "MARKET_NOT_FOUND");
      await refused(sam.accept(beas), "MARKET_NOT_FOUND");
      await refused(bea.run({ kind: "withdraw_offer", offerId: beas }), "MARKET_OFFER_GONE");
      expect(await cal.offerState(fromCal)).toBe("waiting");
    });

    it("reaches every listing of the two with a block, and no offer of anyone else", async () => {
      const [one, two] = [await bidding(), await bidding()];
      const beasOwn = await bea.list((await bottleOf(bea)).bottleId);
      const [fromSam, fromCal] = [await sam.ask(beasOwn), await cal.ask(beasOwn)];
      for (const offer of [() => sam.offer(fromSam), () => cal.offer(fromCal)]) await offer();
      await world.block(sam.accountId, bea.accountId);
      expect([await bea.offerState(one.fromBea), await bea.offerState(two.fromBea), await sam.offerState(fromSam)]).toEqual(["closed", "closed", "closed"]);
      expect([await cal.offerState(one.fromCal), await cal.offerState(two.fromCal), await cal.offerState(fromCal)]).toEqual(["waiting", "waiting", "waiting"]);
    });

    it("reaches everything a person had when they leave, and nothing of others", async () => {
      const [one, two] = [await bidding(), await bidding()];
      await sam.accept(two.beas);
      const before = await told(sam);
      await world.leave(bea.accountId);
      expect(await told(sam)).toEqual(before);
      expect(await cal.offerState(one.fromCal)).toBe("waiting");
      expect(ids(await sam.read({ view: "enquiries", side: "selling" }))).toEqual([two.fromCal, one.fromCal]);
      await sam.accept(one.cals);
      await sam.end(one.listingId, "finished");
      await world.leave(sam.accountId);
      for (const { listingId } of [one, two]) await refused(cal.read({ view: "listing", id: listingId }), "MARKET_NOT_FOUND");
    });

    // No answer shows whether the words are gone from the rows. The live test looks at the tables for that.
    it("takes down what a seller had when they leave", async () => {
      const { listingId, fromBea, beas } = await bidding();
      await sam.accept(beas);
      await world.leave(sam.accountId);
      await refused(bea.read({ view: "listing", id: listingId }), "MARKET_NOT_FOUND");
      expect(await bea.read({ view: "enquiry", id: fromBea })).toMatchObject({ listing: null, offer: { state: "closed" } });
      expect(await told(bea)).toEqual(["offer_accepted"]);
      await refused(sam.read({ view: "mine" }), "PEOPLE_NOT_JOINED");
    });

    it("deletes a buyer's enquiry when they leave, and opens the listing they had agreed on", async () => {
      const { listingId, fromBea, fromCal, beas } = await bidding();
      await sam.accept(beas);
      await world.leave(bea.accountId);
      await refused(sam.read({ view: "enquiry", id: fromBea }), "MARKET_NOT_FOUND");
      expect((await sam.read({ view: "enquiries", side: "selling" })).rows.map(({ enquiryId }) => enquiryId)).toEqual([fromCal]);
      expect(await cal.browse()).toEqual([listingId]);
      await refused(sam.run({ kind: "decline_offer", offerId: beas }), "MARKET_OFFER_GONE");
    });

    it("hides what a person shared while their consent is withdrawn, and brings it back", async () => {
      const { listingId, fromBea, fromCal, beas } = await bidding();
      await world.set(sam.accountId, { consent: "withdrawn" });
      expect(await cal.browse()).toEqual([]);
      expect((await cal.read({ view: "enquiry", id: fromCal })).listing).toBeNull();
      await refused(cal.offer(fromCal), "MARKET_NOT_FOUND");
      expect((await sam.read({ view: "mine" })).rows).toMatchObject([{ state: "open", seller: { state: "hidden", memberId: sam.memberId } }]);
      await world.set(sam.accountId, { consent: "given" });
      await world.set(bea.accountId, { consent: "withdrawn" });
      await refused(sam.read({ view: "enquiry", id: fromBea }), "MARKET_NOT_FOUND");
      await refused(sam.accept(beas), "MARKET_NOT_FOUND");
      expect((await sam.read({ view: "listing", id: listingId })).own).toMatchObject({ enquiries: 1, waitingOffers: 1 });
      await world.set(bea.accountId, { consent: "given" });
      await sam.accept(beas);
    });

    it("takes the listings of a seller who is suspended or turned off out of sight, and tells only the seller why", async () => {
      for (const standing of ["suspended", "turnedOff"] as const) {
        const { listingId, bottleId, fromBea } = await bidding();
        await world.set(sam.accountId, { [standing]: true });
        expect(await bea.browse()).toEqual([]);
        await refused(bea.read({ view: "listing", id: listingId }), "MARKET_NOT_FOUND");
        expect(await bea.read({ view: "enquiry", id: fromBea })).toMatchObject({ listing: null, offer: { state: "waiting" } });
        await refused(bea.offer(fromBea), "MARKET_NOT_FOUND");
        if (standing === "suspended") {
          expect(await sam.state(listingId)).toBe("paused");
          expect(await sam.read({ view: "bottle", id: bottleId })).toMatchObject({ state: "listed", listingId });
        }
        await refused(sam.list((await bottleOf(sam)).bottleId), standing === "suspended" ? "SAFETY_SUSPENDED" : "SETUP_ACTOR_DISABLED");
        await world.set(sam.accountId, { [standing]: false });
        expect(await bea.browse()).toEqual([listingId]);
        await sam.end(listingId);
      }
    });

    it("still lets the seller accept the offer of a suspended buyer, and never one of a buyer who is turned off", async () => {
      const { listingId, fromBea, beas, cals } = await bidding();
      await world.set(bea.accountId, { turnedOff: true });
      for (const act of [() => sam.accept(beas), () => sam.answer(fromBea)]) await refused(act(), "MARKET_NOT_FOUND");
      expect((await sam.read({ view: "enquiry", id: fromBea })).buyer).toEqual({ state: "former" });
      await world.set(cal.accountId, { suspended: true });
      await sam.accept(cals);
      expect(await sam.state(listingId)).toBe("agreed");
      await world.set(cal.accountId, { suspended: false });
      await world.set(sam.accountId, { turnedOff: true });
      expect(await cal.state(listingId)).toBe("agreed");
      await refused(cal.ask(listingId), "MARKET_NOT_FOUND");
    });

    it("closes a listing that a moderator hid to everyone, and leaves the seller only the way to end it", async () => {
      const { listingId, fromBea, beas } = await bidding();
      await world.hide("listing", listingId);
      for (const person of [sam, bea]) await refused(person.read({ view: "listing", id: listingId }), "MARKET_NOT_FOUND");
      expect((await bea.read({ view: "enquiry", id: fromBea })).listing).toBeNull();
      await refused(bea.offer(fromBea), "MARKET_NOT_FOUND");
      await refused(sam.accept(beas), "MARKET_NOT_FOUND");
      await refused(sam.change(listingId, 1), "MARKET_NOT_FOUND");
      expect((await sam.read({ view: "mine" })).rows).toMatchObject([{ listingId, own: { hidden: true } }]);
      await sam.end(listingId);
      expect((await sam.read({ view: "mine" })).rows).toMatchObject([{ state: "ended" }]);
    });

    it("stops an enquiry that a moderator hid, and not the others", async () => {
      const { listingId, fromBea, fromCal, beas, cals } = await bidding();
      await world.hide("listing_enquiry", fromBea);
      for (const person of [sam, bea]) await refused(person.read({ view: "enquiry", id: fromBea }), "MARKET_NOT_FOUND");
      for (const act of [() => sam.accept(beas), () => sam.answer(fromBea), () => bea.offer(fromBea)]) await refused(act(), "MARKET_NOT_FOUND");
      await refused(bea.ask(listingId), "MARKET_ENQUIRED");
      expect((await sam.read({ view: "enquiries", side: "selling" })).rows.map(({ enquiryId }) => enquiryId)).toEqual([fromCal]);
      const [kept] = (await bea.read({ view: "enquiries", side: "buying" })).rows;
      expect(kept).toMatchObject({ enquiryId: fromBea, hidden: true, words: null, offer: { offerId: beas, state: "waiting" } });
      await bea.run({ kind: "withdraw_offer", offerId: kept.offer!.offerId });
      await sam.accept(cals);
      expect(await cal.offerState(fromCal)).toBe("accepted");
      expect(await bea.state(listingId)).toBe("agreed");
    });

    it.each(["a standing", "a switch", "a hidden listing", "a hidden enquiry", "a buyer without consent", "the days"])("never stops a taking back or a no by %s", async (what) => {
      const [one, two, three] = [await bidding(), await bidding(), await bidding()];
      await sam.accept(two.beas);
      await sam.accept(three.beas);
      if (what === "a standing") for (const person of [sam, bea, cal]) await world.set(person.accountId, { ageConfirmed: false, consent: "withdrawn", suspended: true });
      if (what === "a switch") for (const kind of ["listing", "listing_enquiry"] as const) await world.switchKind(kind, false);
      if (what === "a hidden listing") for (const { listingId } of [one, two, three]) await world.hide("listing", listingId);
      if (what === "a hidden enquiry") for (const { fromBea, fromCal } of [one, two, three]) for (const id of [fromBea, fromCal]) await world.hide("listing_enquiry", id);
      if (what === "a buyer without consent") for (const person of [bea, cal]) await world.set(person.accountId, { consent: "withdrawn" });
      if (what === "the days") await world.expire(one.listingId);
      await sam.run({ kind: "decline_offer", offerId: one.beas });
      await cal.run({ kind: "withdraw_offer", offerId: one.cals });
      await bea.run({ kind: "withdraw_offer", offerId: two.beas });
      await sam.end(two.listingId);
      await sam.end(three.listingId, "finished");
    });
  });

  it("tells each side what the other did, about the right listing, and nobody of a finished sale", async () => {
    const all = async (person: Hands) => (await world.notices(person.accountId)).map(({ kind, listingId }) => [kind, listingId]);
    const { listingId, bottleId, beas, cals } = await bidding();
    const other = await sam.list((await bottleOf(sam)).bottleId);
    const asks = [["enquiry_received", listingId], ["enquiry_received", listingId], ["offer_received", listingId]];
    expect(await all(sam)).toEqual([...asks, ["offer_received", listingId]]);
    await cal.run({ kind: "withdraw_offer", offerId: cals });
    const before = await all(sam);
    expect(before).toEqual(asks);
    await sam.accept(beas);
    for (let times = 0; times < 2; times += 1) await world.useBottle(bottleId);
    expect(await all(sam)).toEqual([...before, ["listing_flagged", listingId]]);
    await sam.end(listingId);
    expect(await all(bea)).toEqual([["offer_accepted", listingId], ["offer_closed", listingId]]);
    const onOther = await bea.offer(await bea.ask(other));
    expect(await all(sam)).toEqual([...before, ["listing_flagged", listingId], ["enquiry_received", other], ["offer_received", other]]);
    await sam.accept(onOther);
    const [sams, beas2] = [await all(sam), await all(bea)];
    await sam.end(other, "finished");
    expect([await all(sam), await all(bea)]).toEqual([sams, beas2]);
    expect(sams.every(([kind]) => (MARKET_NOTICES.seller as readonly string[]).includes(kind))).toBe(true);
    expect(beas2.every(([kind]) => (MARKET_NOTICES.buyer as readonly string[]).includes(kind))).toBe(true);
  });

  describe("who may come in", () => {
    it("refuses visitors and people who haven't joined, before anything else", async () => {
      const visitor = hands(world, null);
      const stranger = hands(world, await world.addAccount());
      for (const [person, code] of [[visitor, "SETUP_AUTH_REQUIRED"], [stranger, "PEOPLE_NOT_JOINED"]] as const) {
        for (const query of [{ view: "browse" }, { view: "mine" }, { view: "listing", id: uuid() }] as const) await refused(person.read(query), code);
        await refused(person.ask(uuid()), code);
      }
    });

    it("asks for the age before anything somebody else wrote, whether it exists or not, and never for one's own", async () => {
      const { listingId, bottleId, fromBea } = await talk();
      for (const person of [sam, bea, cal]) await world.set(person.accountId, { ageConfirmed: false });
      for (const query of [
        { view: "browse" }, { view: "enquiries", side: "selling" }, { view: "listing", id: listingId }, { view: "listing", id: uuid() },
        { view: "enquiry", id: fromBea }, { view: "enquiry", id: uuid() }, { view: "bottle", id: bottleId }, { view: "bottle", id: uuid() },
      ] as const) await refused(cal.read(query), "PEOPLE_AGE_NEEDED");
      expect((await sam.read({ view: "mine" })).rows).toHaveLength(1);
      expect(await sam.state(listingId)).toBe("open");
      expect(await sam.read({ view: "bottle", id: bottleId })).toMatchObject({ state: "listed" });
      expect(await bea.read({ view: "enquiry", id: fromBea })).toMatchObject({ listing: null, words: "Is it still there?" });
      expect((await bea.read({ view: "enquiries", side: "buying" })).rows).toHaveLength(1);
      expect((await sam.read({ view: "listing", id: listingId })).own).toMatchObject({ enquiries: 0, waitingOffers: 0 });
      await refused(cal.ask(uuid()), "PEOPLE_AGE_NEEDED");
    });

    it("answers a request that it can't read", async () => {
      const port = world.reader(sam.accountId);
      const invalid = { ok: false, refusal: "MARKET_REQUEST_INVALID" };
      const request = { version: 1, accountId: sam.accountId, operationKey: uuid(), command: { kind: "reopen_listing", listingId: "x" } };
      expect([await port.run(request as never), await port.read({ view: "browse", sort: "price" } as never)]).toEqual([invalid, invalid]);
    });

    it("refuses every command that adds something while the person or the kind may not", async () => {
      const { listingId, fromBea, beas } = await bidding();
      const { bottleId } = await bottleOf(sam);
      const adding = [() => sam.list(bottleId), () => sam.change(listingId, 1), () => sam.accept(beas), () => sam.answer(fromBea), () => bea.ask(listingId), () => bea.offer(fromBea)];
      for (const [standing, usual, code] of [
        [{ ageConfirmed: false }, { ageConfirmed: true }, "PEOPLE_AGE_NEEDED"], [{ consent: "withdrawn" }, { consent: "given" }, "PEOPLE_CONSENT_NEEDED"],
        [{ suspended: true }, { suspended: false }, "SAFETY_SUSPENDED"],
      ] as const) {
        for (const person of [sam, bea]) await world.set(person.accountId, standing);
        for (const act of adding) await refused(act(), code);
        for (const person of [sam, bea]) await world.set(person.accountId, usual);
      }
      await world.switchKind("listing", false);
      for (const act of adding.slice(0, 2)) await refused(act(), "SAFETY_NOT_OPEN");
      await world.switchKind("listing", true);
      await world.switchKind("listing_enquiry", false);
      for (const act of adding.slice(2)) await refused(act(), "SAFETY_NOT_OPEN");
    });

    it("stops after an hour's allowance, counts no refused command, and gives none back", async () => {
      const { listingId, fromBea } = await talk();
      await refused(bea.offer(fromBea, euros(1), 9), "MARKET_LISTING_CHANGED");
      for (let index = 0; index < MARKET_HOURLY_ALLOWANCES.offer; index += 1) {
        const offerId = await bea.offer(fromBea, euros(index + 1));
        if (index === 0) await bea.run({ kind: "withdraw_offer", offerId });
      }
      await refused(bea.offer(fromBea), "SAFETY_SLOW_DOWN");
      await sam.accept((await sam.read({ view: "enquiry", id: fromBea })).offer!.offerId);
      expect(await cal.state(listingId)).toBe("agreed");
    });
  });

  describe("the same request twice", () => {
    it("gives the first answer again and does it once, and refuses another command under the key", async () => {
      const { bottleId } = await bottleOf(sam);
      const steps: [Hands, (last: Record<string, string>) => MarketCommand][] = [
        [sam, () => ({ kind: "create_listing", bottleId, price: null, note: null, historyIds: [] })],
        [bea, ({ listingId }) => ({ kind: "enquire", listingId, words: "Hello" })],
        [sam, ({ enquiryId }) => ({ kind: "answer_enquiry", enquiryId })],
        [bea, ({ enquiryId }) => ({ kind: "make_offer", enquiryId, seenVersion: 1, price: euros(90), terms })],
        [sam, ({ offerId }) => ({ kind: "accept_offer", offerId, terms })],
        [sam, ({ listingId }) => ({ kind: "reopen_listing", listingId })],
        [sam, ({ listingId }) => ({ kind: "end_listing", listingId, outcome: "taken_down" })],
      ];
      const known: Record<string, string> = {};
      const again: (() => Promise<void>)[] = [];
      for (const [by, step] of steps) {
        const [command, key] = [step(known), uuid()];
        const first = await by.run(command, key);
        Object.assign(known, first);
        const repeat = async () => expect(await by.run(command, key)).toEqual({ ...first, replayed: true });
        await repeat();
        again.unshift(repeat);
        await refused(by.run({ kind: "withdraw_offer", offerId: uuid() }, key), "MARKET_KEY_CONFLICT");
      }
      for (const repeat of again) await repeat();
      expect(await told(sam)).toEqual(["enquiry_received", "offer_received"]);
      expect((await sam.read({ view: "mine" })).rows).toHaveLength(1);
    });

    it("keeps nothing for a refused command, asks nothing again for a repeat, and knows a key as one person's own", async () => {
      const { listingId, fromBea } = await talk();
      const key = uuid();
      const offer: Command<"make_offer"> = { kind: "make_offer", enquiryId: fromBea, seenVersion: 1, price: euros(90), terms };
      await refused(bea.run({ ...offer, seenVersion: 9 }, key), "MARKET_LISTING_CHANGED");
      const first = await bea.run(offer, key);
      expect(first).toMatchObject({ replayed: false });
      for (let index = 1; index < MARKET_HOURLY_ALLOWANCES.offer; index += 1) {
        await bea.run(offer, key);
        await bea.offer(fromBea, euros(index));
      }
      await refused(bea.offer(fromBea), "SAFETY_SLOW_DOWN");
      await world.set(bea.accountId, { suspended: true });
      expect(await bea.run(offer, key)).toEqual({ ...first, replayed: true });
      await refused(bea.run({ ...offer, price: euros(91) }, key), "MARKET_KEY_CONFLICT");
      const enquire: MarketCommand = { kind: "enquire", listingId, words: "Hello" };
      const [dan, eve] = [await someone("Dan"), await someone("Eve")];
      const dans = await dan.run(enquire, key) as Extract<MarketResult, { kind: "enquire" }>;
      expect(await eve.run(enquire, key)).toMatchObject({ replayed: false, enquiryId: expect.not.stringMatching(dans.enquiryId) });
    });

    it("stops a command from a page of somebody else's account", async () => {
      const { bottleId } = await bottleOf(sam);
      const command: MarketCommand = { kind: "create_listing", bottleId, price: null, note: null, historyIds: [] };
      const answer = await world.reader(sam.accountId).run({ version: 1, accountId: bea.accountId, operationKey: uuid(), command });
      expect(answer).toEqual({ ok: false, refusal: "ACCOUNT_CHANGED" });
    });
  });
}

describe("Market in memory", () => {
  marketRules(createMarketWorld);

  it("never hands out what it holds", async () => {
    const world = createMarketWorld();
    const { accountId } = await world.addMember("Sam");
    const sam = hands(world, accountId);
    const { bottleId } = await world.addBottle(accountId, { wine: wine() });
    const listingId = await sam.list(bottleId);
    const first = await sam.read({ view: "listing", id: listingId });
    first.wine!.name = "Something else";
    first.price!.amountMinor = "1";
    expect(await sam.read({ view: "listing", id: listingId })).toMatchObject({ wine: { name: "Les Terrasses" }, price: euros(180) });
  });

  it("pages one's own listings", async () => {
    let time = Date.parse("2026-12-26T12:00:00Z");
    const world = createMarketWorld(() => time);
    const { accountId } = await world.addMember("Sam");
    const sam = hands(world, accountId);
    const listed: string[] = [];
    const list = async () => {
      time += 200_000;
      listed.unshift(await sam.list((await world.addBottle(accountId, { wine: wine() })).bottleId));
    };
    while (listed.length < MARKET_PAGE) await list();
    expect(await sam.read({ view: "mine" })).toMatchObject({ next: null });
    await list();
    const one = await sam.read({ view: "mine" });
    const two = await sam.read({ view: "mine", after: one.next! });
    expect([...one.rows, ...two.rows].map(({ listingId }) => listingId)).toEqual(listed);
    expect(two.next).toBeNull();
  });

  it("moves a buyer's notice up once an hour at most, and keeps none for an offer that was taken back", async () => {
    let time = Date.parse("2026-12-26T12:00:00Z");
    const world = createMarketWorld(() => time);
    const [sam, bea] = await Promise.all(["Sam", "Bea"].map(async (name) => hands(world, (await world.addMember(name)).accountId)));
    const list = async () => sam.list((await world.addBottle(sam.accountId, { wine: wine() })).bottleId);
    const [one, two] = [await list(), await list()];
    const [onOne, onTwo] = [await bea.ask(one), await bea.ask(two)];
    const offers = async () => (await world.notices(sam.accountId)).filter(({ kind }) => kind === "offer_received").map(({ listingId }) => listingId);
    await bea.offer(onOne);
    await bea.offer(onTwo);
    time += 3_599_000;
    await bea.offer(onOne);
    expect(await offers()).toEqual([one, two]);
    time += 1_001;
    const again = await bea.offer(onOne);
    expect(await offers()).toEqual([two, one]);
    await bea.run({ kind: "withdraw_offer", offerId: again });
    expect(await offers()).toEqual([two]);
    await bea.offer(onOne);
    expect(await offers()).toEqual([two, one]);
    for (const enquiry of [onOne, onTwo, onOne]) await sam.run({ kind: "decline_offer", offerId: await bea.offer(enquiry) });
    expect((await world.notices(bea.accountId)).map(({ listingId }) => listingId)).toEqual([two, one]);
  });

  it("gives the allowance back after an hour, and a listing thirty days", async () => {
    let time = Date.parse("2026-12-26T12:00:00Z");
    const world = createMarketWorld(() => time);
    const { accountId } = await world.addMember("Sam");
    const sam = hands(world, accountId);
    const { bottleId } = await world.addBottle(accountId, { wine: wine() });
    const listingId = await sam.list(bottleId);
    for (let index = 1; index < MARKET_HOURLY_ALLOWANCES.listing; index += 1) await sam.change(listingId, 1);
    time += 3_599_999;
    await refused(sam.change(listingId, 1), "SAFETY_SLOW_DOWN");
    time += 2;
    await sam.change(listingId, 1);
    time += 30 * 86_400_000 - 1;
    expect(await sam.state(listingId)).toBe("open");
    time += 2;
    expect(await sam.state(listingId)).toBe("expired");
  });
});
