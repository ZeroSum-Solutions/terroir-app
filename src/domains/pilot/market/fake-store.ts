import type { z } from "zod";

import { canContact } from "@/domains/pilot/safety/port";

import {
  canSeeEnquiry, canSeeListing, listingState,
  type listedWineSchema, type MarketAnswer, type MarketRefusalCode, type MARKET_NOTICES, type OFFER_STATES, type Price, type sharedHistorySchema,
} from "./port";

/** What the fake of `./fake` holds, and what is true about it. The commands and reads are there. */

export type Wine = z.infer<typeof listedWineSchema>;
export type SharedEntry = z.infer<typeof sharedHistorySchema>;
export type Notice = (typeof MARKET_NOTICES)["seller" | "buyer"][number];
export type Member = { accountId: string; memberId: string };
/** `suspended`: "unsigned" is over something that readers see without learning who wrote it, and true is over anything else. */
export type Standing = { ageConfirmed: boolean; consent: "given" | "withdrawn"; suspended: boolean | "unsigned"; turnedOff: boolean };

export type Account = Member & Standing & { displayName: string; joined: boolean };
type Entry = { entryId: string; current: boolean; copy: SharedEntry };
export type Bottle = { bottleId: string; owner: Account; wine: Wine | null; vintageMissing: boolean; sizeMl: number; sealed: boolean; history: Entry[] };
export type Shown = { wine: Wine; price: Price | null; note: string | null; history: SharedEntry[] };
export type Listing = Shown & {
  id: string; seller: Account; bottle: Bottle; historyIds: string[]; version: number; listedAt: number; expiresAt: number;
  bottleGone: boolean; outcome: "finished" | "taken_down" | null; deleted: boolean;
};
export type Asked = { id: string; listing: Listing; buyer: Account; words: string; askedAt: number; chatId: string | null; deleted: boolean };
export type Offer = {
  id: string; enquiry: Asked; price: Price; state: (typeof OFFER_STATES)[number]; madeAt: number; settledAt: number | null; wineChanged: boolean;
};

class Refused extends Error {
  constructor(readonly code: MarketRefusalCode) { super(code); }
}
export function refuse(code: MarketRefusalCode): never { throw new Refused(code); }
/** Runs without a pause, so two calls never mix. Copies the answer, so a caller can't change what is stored. */
export async function settled<T>(work: () => T): Promise<MarketAnswer<T>> {
  try {
    return { ok: true, value: structuredClone(work()) };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: error.code };
    throw error;
  }
}

export const HOUR = 3_600_000_000;
export const moment = (micros: number) => `${new Date(Math.floor(micros / 1000)).toISOString().slice(0, -1)}${String(micros % 1000).padStart(3, "0")}Z`;
export const same = (one: unknown, other: unknown) => JSON.stringify(one) === JSON.stringify(other);
export const pair = (one: string, other: string) => `${one} ${other}`;

/** `clock` is in milliseconds since 1970. */
export function createStore(clock: () => number) {
  const accounts = new Map<string, Account>();
  const bottles = new Map<string, Bottle>();
  const listings = new Map<string, Listing>();
  const enquiries = new Map<string, Asked>();
  const offers = new Map<string, Offer>();
  const [blocks, mutes, hidden, off] = [new Set<string>(), new Set<string>(), new Set<string>(), new Set<string>()];
  const chats = new Map<string, string>();
  let told: { to: Account; kind: Notice; listingId: string; by: Account | null; at: number }[] = [];
  let last = 0;

  const now = () => Math.max(clock() * 1000, last);
  /** Later than every one before it. */
  const stamp = () => (last = Math.max(clock() * 1000, last + 1));
  const newId = () => crypto.randomUUID() as string;
  /**
   * As in Inbox: none comes from a muted person, and the same news about the same listing takes the place of the earlier one. What
   * a buyer sends does so once an hour at most.
   */
  function notify(to: Account, kind: Notice, listing: Listing, by: Account | null = null): void {
    if (by && mutes.has(pair(to.accountId, by.accountId))) return;
    const isSame = isNews(to, kind, listing, by);
    if (by && told.some((one) => isSame(one) && now() - one.at < HOUR)) return;
    told = [...told.filter((one) => !isSame(one)), { to, kind, listingId: listing.id, by, at: now() }];
  }
  const isNews = (to: Account, kind: Notice, { id }: Listing, by: Account | null) => (one: (typeof told)[number]) =>
    one.to === to && one.kind === kind && one.listingId === id && one.by === by;
  function forgetNotice(to: Account, kind: Notice, listing: Listing, by: Account): void {
    const isSame = isNews(to, kind, listing, by);
    told = told.filter((one) => !isSame(one));
  }
  const noticesOf = (accountId: string) => told.filter(({ to }) => to.accountId === accountId).map(({ kind, listingId }) => ({ kind, listingId }));
  /** The one chat of two people, or a new one when either had left it. */
  function openChat(one: Account, other: Account): string {
    const both = [one.memberId, other.memberId].sort().join(" ");
    const chatId = chats.get(both) ?? newId();
    chats.set(both, chatId);
    return chatId;
  }
  const closeChat = (chatId: string) => { for (const [both, open] of chats) if (open === chatId) chats.delete(both); };

  const blocked = (one: Account, other: Account) => blocks.has(pair(one.accountId, other.accountId)) || blocks.has(pair(other.accountId, one.accountId));
  const isHidden = (kind: string, id: string) => hidden.has(pair(kind, id));
  const offersOn = (listing: Listing) => [...offers.values()].filter(({ enquiry }) => enquiry.listing === listing);
  const acceptedOn = (listing: Listing) => offersOn(listing).find(({ state }) => state === "accepted")?.id ?? null;
  const stateOf = (listing: Listing) => listingState({
    ended: listing.outcome !== null, agreed: acceptedOn(listing) !== null, bottleGone: listing.bottleGone,
    sellerAway: listing.seller.suspended === true || listing.seller.turnedOff, expired: listing.expiresAt <= now(),
  });

  const seen = (me: Account, writer: Account, deleted: boolean) => ({
    viewer: me.joined && me.ageConfirmed ? "member" as const : "not_joined" as const, own: me === writer, deleted,
    /** An account that was turned off closes its things to others just as a withdrawn consent does, and a report looks past both. */
    blocked: blocked(me, writer), withdrawn: writer.consent === "withdrawn" || writer.turnedOff,
  });
  const enquiryOf = (me: Account, listing: Listing) => [...enquiries.values()].find((one) => one.listing === listing && one.buyer === me && !one.deleted);
  const seesListing = (me: Account, listing: Listing) => canSeeListing({
    ...seen(me, listing.seller, listing.deleted), hidden: isHidden("listing", listing.id), state: stateOf(listing), enquired: !!enquiryOf(me, listing),
  });
  const seesEnquiry = (me: Account, enquiry: Asked) => canSeeEnquiry({
    ...seen(me, enquiry.buyer, enquiry.deleted), hidden: isHidden("listing_enquiry", enquiry.id), asked: enquiry.listing.seller === me,
  });
  const reaches = (from: Account, to: Account) => canContact({
    same: from === to, blocked: blocked(from, to), bothMembers: from.joined && to.joined && !to.turnedOff && to.consent === "given",
  });

  function settle(offer: Offer, state: Offer["state"], notice?: Notice): void {
    Object.assign(offer, { state, settledAt: stamp() });
    if (notice) notify(offer.enquiry.buyer, notice, offer.enquiry.listing);
  }
  /** Closes the offers that wait, and with `accepted` the accepted one too. Nothing changes the offers on an ended listing. */
  function closeOffers(listing: Listing, { accepted, notice, of }: { accepted: boolean; notice: boolean; of?: Account }): void {
    if (listing.outcome !== null) return;
    for (const offer of offersOn(listing)) {
      const counts = offer.state === "waiting" || (accepted && offer.state === "accepted");
      if (counts && (!of || offer.enquiry.buyer === of)) settle(offer, "closed", notice ? "offer_closed" : undefined);
    }
  }

  function ownBottle(me: Account, bottleId: string): Bottle {
    const bottle = bottles.get(bottleId);
    return bottle?.owner === me ? bottle : refuse("MARKET_NOT_FOUND");
  }
  const liveListing = (bottle: Bottle) => [...listings.values()].find((listing) => listing.bottle === bottle && listing.outcome === null);
  function ownListing(me: Account, id: string): Listing {
    const listing = listings.get(id);
    return listing?.seller === me ? listing : refuse("MARKET_NOT_FOUND");
  }
  /** Null once a moderator hid the page, as `name_wine` and `linked_wine` have it. */
  const wineOf = (wine: Wine | null) => (wine && isHidden("wine_page", wine.wineId) ? null : wine);
  /** The bottle of this listing got another year. `wine` is what a save would take now, or null when it would find none. */
  function correctWine(listing: Listing, wine: Wine | null): void {
    const right = wine ?? { ...listing.wine, editionId: null, vintage: null };
    if (right.wineId === listing.wine.wineId && right.editionId === listing.wine.editionId) return;
    closeOffers(listing, { accepted: false, notice: true });
    for (const offer of offersOn(listing)) if (offer.state === "accepted") offer.wineChanged = true;
    Object.assign(listing, { wine: right, version: listing.version + 1 });
  }
  function member(accountId: string | null): Account {
    const me = accountId === null ? undefined : accounts.get(accountId);
    if (!me) return refuse("SETUP_AUTH_REQUIRED");
    if (me.turnedOff) return refuse("SETUP_ACTOR_DISABLED");
    return me.joined ? me : refuse("PEOPLE_NOT_JOINED");
  }

  return {
    accounts, bottles, listings, enquiries, offers, blocks, mutes, hidden, off, now, stamp, newId, notify, forgetNotice, noticesOf, openChat, closeChat, isHidden, offersOn, acceptedOn, stateOf,
    enquiryOf, seesListing, seesEnquiry, reaches, settle, closeOffers, ownBottle, liveListing, ownListing, wineOf, correctWine, member,
  };
}
