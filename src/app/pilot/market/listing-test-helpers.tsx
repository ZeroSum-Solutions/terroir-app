import { MARKET_TERMS, type Price } from "@/domains/pilot/market/port";

import { bea, entriesOf, pretendMarket, run, sam, show, terrasses, type Copies, type Server } from "./market-test-helpers";
import { OneListing } from "./one-listing";

export type Context = { server: Server; listingId: string; bottleId: string };
export const eur = (amountMinor: string): Price => ({ amountMinor, currency: "EUR" });
export const terms = MARKET_TERMS.version;
export const past: Copies = [
  { kind: "bought", source: "paper", when: "2019-05", words: "Six bottles.\nI have the receipt.", confidence: "sure" },
  { kind: "added", source: "receipt", when: "2026-11-02", words: null, confidence: null },
];

/** Sam's listing, opened by `reader`. `prepare` runs once it is there. `corrected`: what Sam writes about the bottle later, with the last of its `entryIds`. */
export async function openListing({ reader = sam, prepare = () => null, history = [], corrected = [], price = eur("18000"), note = "One of three." }: {
  reader?: string; prepare?: (context: Context & { entryIds: string[] }) => unknown; history?: Copies; corrected?: Copies; price?: Price | null; note?: string | null;
} = {}) {
  const server = await pretendMarket(reader);
  const { bottleId, entryIds } = await server.world.addBottle(sam, { wine: terrasses, history: [...history, ...corrected] });
  server.past.set(bottleId, entriesOf(entryIds, history));
  const { listingId } = await run(server.world, sam, { kind: "create_listing", bottleId, price, note, historyIds: entryIds.slice(0, history.length) });
  await prepare({ server, listingId, bottleId, entryIds });
  const page = await show(<OneListing listingId={listingId} />);
  const saved = async () => {
    const answer = await server.world.reader(sam).read({ view: "listing", id: listingId });
    return answer.ok ? answer.value : null;
  };
  return { server, listingId, bottleId, entryIds, page, saved };
}

/** Sam's listing with Bea's question about it, and her offer unless it is null. Opened by `reader`. */
export async function openAsked({ reader = bea, price = eur("18000"), offer = null, prepare = () => null }: {
  reader?: string; price?: Price | null; offer?: Price | null; prepare?: (context: Context & { offerId: string }) => unknown;
} = {}) {
  const server = await pretendMarket(reader);
  const { world } = server;
  const { bottleId } = await world.addBottle(sam, { wine: terrasses });
  const { listingId } = await run(world, sam, { kind: "create_listing", bottleId, price, note: null, historyIds: [] });
  const { enquiryId } = await run(world, bea, { kind: "enquire", listingId, words: "Is the label clean?" });
  const offerId = offer ? (await run(world, bea, { kind: "make_offer", enquiryId, seenVersion: 1, price: offer, terms })).offerId : "";
  await prepare({ server, listingId, bottleId, offerId });
  const page = await show(<OneListing listingId={listingId} />);
  const latest = async () => {
    const answer = await world.reader(bea).read({ view: "enquiry", id: enquiryId });
    return answer.ok && answer.value.offer ? { state: answer.value.offer.state, price: answer.value.offer.price } : null;
  };
  return { server, listingId, bottleId, enquiryId, offerId, page, latest };
}

/** The offer that waits for Sam, on the newest question that has one. */
export async function latestOffer({ world }: Server) {
  const list = await world.reader(sam).read({ view: "enquiries", side: "selling" });
  return list.ok ? list.value.rows.flatMap(({ offer }) => (offer?.state === "waiting" ? [offer.offerId] : []))[0] : "";
}
