import type { Person } from "@/domains/pilot/people/port";
import { actRefusal } from "@/domains/pilot/safety/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import {
  createStore, HOUR, moment, pair, refuse, same, settled,
  type Account, type Asked, type Bottle, type Listing, type Member, type Notice, type Offer, type SharedEntry, type Shown, type Standing, type Wine,
} from "./fake-store";
import {
  isMarketRefusal, LISTING_DAYS, MARKET_ACTS, MARKET_HOURLY_ALLOWANCES, MARKET_PAGE, MARKET_TERMS, marketQuerySchema, marketRequestSchema, sellerSteps,
  type Enquiry, type ListingCard, type MarketCommand, type MarketPort, type MarketQuery, type MarketRead, type MarketResult, type MarketView, type SellerStep,
} from "./port";

/**
 * Market in memory: the rules of `port.ts` with no database, for screens and tests until the real adapter exists. It holds invented
 * people and bottles, and forgets everything when the process ends. What other lanes own (people, blocks, bottles, wine pages,
 * chats and notices) is stood in for by the plain methods of `MarketWorld`. It is not a permission boundary.
 */

/** What a test or a screen needs around the port. The live tests build the same one on the local database. People go by account id. */
export interface MarketWorld {
  /** Joined, with a current age answer and consent. `accountId` is for somebody who already has an account. */
  addMember(displayName: string, accountId?: string): Promise<Member>;
  /** Signed in and never joined. */
  addAccount(): Promise<string>;
  /**
   * A sealed bottle in this person's own cellar. `wine` is the page it is linked to, `history` what its owner could show.
   * `vintageMissing`: the bottle has a vintage that the page lacks.
   */
  addBottle(owner: string, bottle: { bottleId?: string; wine: Wine | null; vintageMissing?: boolean; sizeMl?: number; history?: SharedEntry[] }): Promise<{ bottleId: string; entryIds: string[] }>;
  /** The port for one signed-in account. Null is a visitor, who is refused everything. */
  reader(accountId: string | null): MarketPort;
  /** Opens, finishes or retires the bottle. */
  useBottle(bottleId: string): Promise<void>;
  /** Links the bottle's wine to a page or to none, or gives the page the vintage it lacked. `vintageMissing` as in `addBottle`. */
  linkWine(bottleId: string, wine: Wine | null, vintageMissing?: boolean): Promise<void>;
  /** The owner corrects the year of the bottle's wine. `wine` is its page then, or null when none is linked. `vintageMissing` as in `addBottle`. */
  correctYear(bottleId: string, wine: Wine | null, vintageMissing?: boolean): Promise<void>;
  /** The owner corrects or takes back one entry, so its id is no longer current. */
  dropEntry(entryId: string): Promise<void>;
  block(by: string, of: string): Promise<void>;
  unblock(by: string, of: string): Promise<void>;
  mute(by: string, of: string): Promise<void>;
  set(accountId: string, standing: Partial<Standing>): Promise<void>;
  /** Closes the person's profile. */
  leave(accountId: string): Promise<void>;
  /** A moderator hides an item, or shows it again. */
  hide(kind: "listing" | "listing_enquiry" | "wine_page", id: string, hidden?: boolean): Promise<void>;
  /** Both kinds are on in a new world. */
  switchKind(kind: "listing" | "listing_enquiry", on: boolean): Promise<void>;
  /** One of the two leaves their chat, in Inbox. */
  leaveChat(chatId: string): Promise<void>;
  /** As if the listing's days had gone by. */
  expire(listingId: string): Promise<void>;
  /** What was sent to this person and not taken back, the latest last, also what Inbox's list leaves out by now. */
  notices(accountId: string): Promise<{ kind: Notice; listingId: string }[]>;
}

type Command<K extends MarketCommand["kind"]> = Extract<MarketCommand, { kind: K }>;

/** Newest first. No two rows have the same time here, so the time alone marks a place. */
function pageOf<R, T>(rows: R[], time: (row: R) => number, after: string | undefined, show: (row: R) => T): { rows: T[]; next: string | null } {
  if (after !== undefined && !/^\d{1,16}$/.test(after)) return refuse("MARKET_REQUEST_INVALID");
  const rest = rows.filter((row) => after === undefined || time(row) < Number(after)).sort((one, other) => time(other) - time(one));
  const page = rest.slice(0, MARKET_PAGE);
  return { rows: page.map(show), next: rest.length > MARKET_PAGE ? String(time(page[MARKET_PAGE - 1])) : null };
}

/** `clock` is in milliseconds since 1970. */
export function createMarketWorld(clock: () => number = () => Date.now()): MarketWorld {
  const {
    accounts, bottles, listings, enquiries, offers, blocks, mutes, hidden, off, now, stamp, newId, notify, forgetNotice, noticesOf, openChat, closeChat, isHidden,
    offersOn, acceptedOn, stateOf, enquiryOf, seesListing, seesEnquiry, reaches, settle, closeOffers, ownBottle, liveListing, ownListing, wineOf, correctWine, member,
  } = createStore(clock);
  const answers = new Map<string, { command: MarketCommand; result: MarketResult }>();
  let uses: { by: Account; action: string; at: number }[] = [];

  /* ---------------------------------------------------------------- What a person does. Every check comes before the first change, so a refusal leaves nothing behind. */

  function assertStep(listing: Listing, step: SellerStep): void {
    if (!sellerSteps({ state: stateOf(listing), bottleGone: listing.bottleGone }).includes(step)) refuse("MARKET_NOT_NOW");
  }

  function contents(bottle: Bottle, { price, note, historyIds, ...command }: Command<"create_listing" | "change_listing">): Shown & { historyIds: string[] } {
    const wine = wineOf(bottle.wine) ?? refuse("MARKET_WINE_NEEDED");
    if (command.kind === "create_listing" && !same(command.wine, { wineId: wine.wineId, editionId: wine.editionId })) return refuse("MARKET_LISTING_CHANGED");
    const entries = bottle.history.filter(({ entryId, current }) => current && historyIds.includes(entryId));
    if (entries.length !== historyIds.length) return refuse("MARKET_HISTORY_CHANGED");
    return { wine, price, note, history: entries.map(({ copy }) => copy), historyIds: entries.map(({ entryId }) => entryId) };
  }
  const saved = ({ id, version, expiresAt }: Listing) => ({ listingId: id, listingVersion: version, expiresAt: moment(expiresAt) });
  const days = LISTING_DAYS * 24 * HOUR;
  function create(me: Account, command: Command<"create_listing">) {
    const bottle = ownBottle(me, command.bottleId);
    if (!bottle.sealed) return refuse("MARKET_BOTTLE_GONE");
    if (liveListing(bottle)) return refuse("MARKET_BOTTLE_LISTED");
    const shown = contents(bottle, command);
    const listedAt = stamp();
    const listing: Listing = {
      ...shown, id: newId(), seller: me, bottle, version: 1, listedAt, expiresAt: listedAt + days, bottleGone: false, outcome: null, deleted: false,
    };
    listings.set(listing.id, listing);
    return { bottleId: bottle.bottleId, ...saved(listing) };
  }
  function change(me: Account, command: Command<"change_listing">) {
    const listing = ownListing(me, command.listingId);
    if (!seesListing(me, listing)) return refuse("MARKET_NOT_FOUND");
    assertStep(listing, "change");
    if (listing.version !== command.seenVersion) return refuse("MARKET_LISTING_CHANGED");
    const { historyIds, ...shown } = contents(listing.bottle, command);
    const readers = ({ wine: { wineId, editionId }, price, note, history }: Shown) => ({ wineId, editionId, price, note, history });
    if (!same(readers(listing), readers(shown))) {
      closeOffers(listing, { accepted: false, notice: true });
      listing.version += 1;
    }
    Object.assign(listing, shown, { historyIds, expiresAt: stamp() + days });
    return saved(listing);
  }
  function endOrReopen(me: Account, command: Command<"end_listing" | "reopen_listing">) {
    const listing = ownListing(me, command.listingId);
    if (command.kind === "reopen_listing" && !seesListing(me, listing)) return refuse("MARKET_NOT_FOUND");
    const step = command.kind === "reopen_listing" ? "reopen" : command.outcome === "finished" ? "finish" : "take_down";
    assertStep(listing, step);
    if (acceptedOn(listing) !== command.acceptedOfferId) return refuse("MARKET_NOT_NOW");
    if (step !== "finish") closeOffers(listing, { accepted: true, notice: true });
    if (command.kind === "end_listing") listing.outcome = command.outcome;
    return { listingId: listing.id };
  }

  function enquire(me: Account, { listingId, words }: Command<"enquire">) {
    const listing = listings.get(listingId);
    if (!listing || !seesListing(me, listing)) return refuse("MARKET_NOT_FOUND");
    if (listing.seller === me) return refuse("MARKET_SELF");
    if (!reaches(me, listing.seller)) return refuse("MARKET_NOT_FOUND");
    if (enquiryOf(me, listing)) return refuse("MARKET_ENQUIRED");
    if (!wineOf(listing.wine)) return refuse("MARKET_NOT_NOW");
    const enquiry: Asked = { id: newId(), listing, buyer: me, words, askedAt: stamp(), chatId: null, deleted: false };
    enquiries.set(enquiry.id, enquiry);
    notify(listing.seller, "enquiry_received", listing, me);
    return { listingId, enquiryId: enquiry.id };
  }
  function answer(me: Account, { enquiryId }: Command<"answer_enquiry">) {
    const enquiry = enquiries.get(enquiryId);
    if (enquiry?.listing.seller !== me || !seesEnquiry(me, enquiry) || !reaches(me, enquiry.buyer)) return refuse("MARKET_NOT_FOUND");
    const chatId = enquiry.chatId ??= openChat(me, enquiry.buyer);
    return { enquiryId, chatId };
  }
  /** For an offer or a yes to one: this person still sees the enquiry and its listing, and can contact the other side. */
  function assertBetween(me: Account, enquiry: Asked, other: Account): void {
    if (!seesEnquiry(me, enquiry) || !seesListing(me, enquiry.listing) || !reaches(me, other)) refuse("MARKET_NOT_FOUND");
  }
  function makeOffer(me: Account, { enquiryId, seenVersion, price, terms }: Command<"make_offer">) {
    const enquiry = enquiries.get(enquiryId);
    if (enquiry?.buyer !== me) return refuse("MARKET_NOT_FOUND");
    const { listing } = enquiry;
    assertBetween(me, enquiry, listing.seller);
    if (stateOf(listing) !== "open" || !wineOf(listing.wine)) return refuse("MARKET_NOT_NOW");
    if (listing.version !== seenVersion) return refuse("MARKET_LISTING_CHANGED");
    if (terms !== MARKET_TERMS.version) return refuse("MARKET_TERMS_CHANGED");
    if (listing.price && listing.price.currency !== price.currency) return refuse("MARKET_REQUEST_INVALID");
    for (const earlier of offersOn(listing)) if (earlier.enquiry === enquiry && earlier.state === "waiting") settle(earlier, "withdrawn");
    const offer: Offer = { id: newId(), enquiry, price, state: "waiting", madeAt: stamp(), settledAt: null, wineChanged: false };
    offers.set(offer.id, offer);
    notify(listing.seller, "offer_received", listing, me);
    return { enquiryId, offerId: offer.id };
  }
  function withdraw(me: Account, { offerId }: Command<"withdraw_offer">) {
    const offer = offers.get(offerId);
    if (offer?.enquiry.buyer !== me) return refuse("MARKET_NOT_FOUND");
    const { listing } = offer.enquiry;
    if (listing.outcome !== null || !["waiting", "accepted"].includes(offer.state)) return refuse("MARKET_OFFER_GONE");
    if (offer.state === "accepted") notify(listing.seller, "agreement_ended", listing);
    else forgetNotice(listing.seller, "offer_received", listing, me);
    settle(offer, "withdrawn");
    return { offerId };
  }
  function accept(me: Account, { offerId, terms }: Command<"accept_offer">) {
    const offer = offers.get(offerId) ?? refuse("MARKET_NOT_FOUND");
    const { enquiry } = offer;
    const listing = ownListing(me, enquiry.listing.id);
    assertBetween(me, enquiry, enquiry.buyer);
    if (offer.state !== "waiting") return refuse("MARKET_OFFER_GONE");
    assertStep(listing, "accept");
    if (!wineOf(listing.wine)) return refuse("MARKET_NOT_NOW");
    if (terms !== MARKET_TERMS.version) return refuse("MARKET_TERMS_CHANGED");
    settle(offer, "accepted", "offer_accepted");
    closeOffers(listing, { accepted: false, notice: true });
    const chatId = enquiry.chatId = openChat(me, enquiry.buyer);
    return { offerId, chatId };
  }
  function decline(me: Account, { offerId }: Command<"decline_offer">) {
    const offer = offers.get(offerId) ?? refuse("MARKET_NOT_FOUND");
    ownListing(me, offer.enquiry.listing.id);
    if (offer.state !== "waiting") return refuse("MARKET_OFFER_GONE");
    settle(offer, "declined", "offer_declined");
    return { offerId };
  }

  function carryOut(me: Account, command: MarketCommand) {
    switch (command.kind) {
      case "create_listing": return create(me, command);
      case "change_listing": return change(me, command);
      case "end_listing": case "reopen_listing": return endOrReopen(me, command);
      case "enquire": return enquire(me, command);
      case "answer_enquiry": return answer(me, command);
      case "make_offer": return makeOffer(me, command);
      case "withdraw_offer": return withdraw(me, command);
      case "accept_offer": return accept(me, command);
      case "decline_offer": return decline(me, command);
    }
  }
  /** `assert_can_act`. The use it answers counts only when the command is carried out. */
  function assertCanAct(me: Account, kind: keyof typeof MARKET_ACTS): (typeof uses)[number] {
    const act = MARKET_ACTS[kind];
    uses = uses.filter((use) => now() - use.at < HOUR);
    const refusal = actRefusal({
      signedIn: true, joined: me.joined, ageConfirmed: me.ageConfirmed, consented: me.consent === "given", suspended: me.suspended,
      switchedOn: !off.has(act.kind),
      underAllowance: uses.filter((use) => use.by === me && use.action === act.action).length < MARKET_HOURLY_ALLOWANCES[act.action],
    });
    if (refusal === null) return { by: me, action: act.action, at: now() };
    if (isMarketRefusal(refusal)) return refuse(refusal);
    throw new Error(refusal);
  }

  function run(accountId: string | null, input: unknown): MarketResult {
    if (accountId === null) return refuse("SETUP_AUTH_REQUIRED");
    const parsed = marketRequestSchema.safeParse(input);
    if (!parsed.success) return refuse("MARKET_REQUEST_INVALID");
    const { command, operationKey } = parsed.data;
    if (parsed.data.accountId !== accountId) return refuse(ACCOUNT_CHANGED);
    const me = member(accountId);
    const key = pair(accountId, operationKey);
    const first = answers.get(key);
    if (first) return same(first.command, command) ? { ...first.result, replayed: true } : refuse("MARKET_KEY_CONFLICT");
    const use = command.kind in MARKET_ACTS ? assertCanAct(me, command.kind as keyof typeof MARKET_ACTS) : null;
    const result = { version: 1, operationKey, replayed: false, kind: command.kind, ...carryOut(me, command) } as MarketResult;
    if (use) uses.push(use);
    answers.set(key, { command, result });
    return result;
  }

  /* ---------------------------------------------------------------- What a person reads. */

  const person = ({ memberId, displayName, joined, turnedOff, consent }: Account): Person => {
    if (!joined || turnedOff) return { state: "former" };
    if (consent === "withdrawn") return { state: "hidden", memberId };
    return { state: "member", memberId, handle: `member_${memberId.slice(0, 8)}`, displayName };
  };
  const card = (listing: Listing): ListingCard => ({
    listingId: listing.id, sizeMl: listing.bottle.sizeMl, price: listing.price, wine: wineOf(listing.wine), seller: person(listing.seller),
    state: stateOf(listing), listedAt: moment(listing.listedAt), expiresAt: moment(listing.expiresAt), bottleGone: listing.bottleGone,
  });
  function row(me: Account, enquiry: Asked): Enquiry {
    const offer = offersOn(enquiry.listing).findLast((one) => one.enquiry === enquiry);
    return {
      enquiryId: enquiry.id, listingId: enquiry.listing.id, side: enquiry.buyer === me ? "buying" : "selling",
      listing: seesListing(me, enquiry.listing) ? card(enquiry.listing) : null, buyer: person(enquiry.buyer),
      hidden: isHidden("listing_enquiry", enquiry.id), words: isHidden("listing_enquiry", enquiry.id) ? null : enquiry.words,
      askedAt: moment(enquiry.askedAt), chatId: enquiry.chatId,
      offer: offer ? {
        offerId: offer.id, price: offer.price, state: offer.state, madeAt: moment(offer.madeAt),
        settledAt: offer.settledAt === null ? null : moment(offer.settledAt), wineChanged: offer.wineChanged,
      } : null,
    };
  }
  /** What `enquiries` holds for one side, or for one listing. */
  const asked = (me: Account, side: "buying" | "selling", listingId?: string) => [...enquiries.values()].filter((one) =>
    (side === "buying" ? one.buyer === me : one.listing.seller === me && seesEnquiry(me, one))
    && (listingId === undefined ? !mutes.has(pair(me.accountId, one.buyer.accountId)) : one.listing.id === listingId));
  function own(me: Account, listing: Listing) {
    const rows = asked(me, "selling", listing.id).map((enquiry) => row(me, enquiry));
    return {
      bottleId: listing.bottle.bottleId, hidden: isHidden("listing", listing.id), outcome: listing.outcome, acceptedOfferId: acceptedOn(listing),
      enquiries: rows.length, waitingOffers: rows.filter(({ offer }) => offer?.state === "waiting").length,
    };
  }
  /** Asked before anything that somebody else wrote is looked for, so the answer is the same for an id that never was. */
  const assertAge = (me: Account) => { if (!me.ageConfirmed) refuse("PEOPLE_AGE_NEEDED"); };
  const listedAt = (listing: Listing) => listing.listedAt;

  function read(accountId: string | null, input: MarketQuery): MarketRead<MarketView> {
    const me = member(accountId);
    const parsed = marketQuerySchema.safeParse(input);
    if (!parsed.success) return refuse("MARKET_REQUEST_INVALID");
    const query = parsed.data;
    switch (query.view) {
      case "browse": {
        assertAge(me);
        const onShow = [...listings.values()].filter((listing) => stateOf(listing) === "open" && seesListing(me, listing) && wineOf(listing.wine)
          && (query.wineId === undefined || listing.wine.wineId === query.wineId)
          && (query.sellerId === undefined ? !mutes.has(pair(me.accountId, listing.seller.accountId)) : listing.seller.memberId === query.sellerId));
        return pageOf(onShow, listedAt, query.after, card);
      }
      case "listing": {
        const listing = listings.get(query.id);
        const isOwn = listing?.seller === me;
        if (!isOwn) assertAge(me);
        if (!listing || !seesListing(me, listing)) return refuse("MARKET_NOT_FOUND");
        const agreed = offersOn(listing).some(({ state, enquiry }) => state === "accepted" && enquiry.buyer === me);
        const keeps = isOwn || agreed || listing.outcome === null;
        return {
          ...card(listing), listingVersion: listing.version, note: keeps ? listing.note : null, history: keeps ? listing.history : [],
          own: isOwn ? { ...own(me, listing), historyIds: listing.historyIds } : null, enquiryId: enquiryOf(me, listing)?.id ?? null,
        };
      }
      case "mine": {
        const mine = [...listings.values()].filter((listing) => listing.seller === me);
        return pageOf(mine, listedAt, query.after, (listing) => ({ ...card(listing), own: own(me, listing) }));
      }
      case "enquiries":
        if (query.side === "selling") assertAge(me);
        return pageOf(asked(me, query.side, query.listingId), ({ askedAt }) => askedAt, query.after, (enquiry) => row(me, enquiry));
      case "enquiry": {
        const enquiry = enquiries.get(query.id);
        if (enquiry?.buyer !== me) assertAge(me);
        return enquiry && seesEnquiry(me, enquiry) ? row(me, enquiry) : refuse("MARKET_NOT_FOUND");
      }
      case "bottle": {
        if (off.has("listing")) return refuse("SAFETY_NOT_OPEN");
        if (bottles.get(query.id)?.owner !== me) assertAge(me);
        const bottle = ownBottle(me, query.id);
        const { bottleId, sizeMl, sealed } = bottle;
        const [wine, listing] = [wineOf(bottle.wine), sealed ? liveListing(bottle) : undefined];
        return {
          bottleId, sizeMl, wine, vintageMissing: wine !== null && bottle.vintageMissing, listingId: listing?.id ?? null,
          state: !sealed ? "bottle_gone" : listing ? "listed" : wine ? "ready" : "wine_needed",
        };
      }
    }
  }

  /* ---------------------------------------------------------------- What happens around it. */

  const accountOf = (id: string) => accounts.get(id) ?? (() => { throw new Error("No such account."); })();
  const add = (displayName: string, joined: boolean, accountId = newId()) => {
    const account: Account = {
      accountId, memberId: newId(), displayName, joined, ageConfirmed: joined, consent: "given", suspended: false, turnedOff: false,
    };
    accounts.set(account.accountId, account);
    return account;
  };
  const flip = (set: Set<string>, key: string, on: boolean) => { if (on) set.add(key); else set.delete(key); };

  return {
    async addMember(displayName, account) { const { accountId, memberId } = add(displayName, true, account); return { accountId, memberId }; },
    async addAccount() { return add("", false).accountId; },
    async addBottle(owner, { bottleId = newId(), wine, vintageMissing = false, sizeMl = 750, history = [] }) {
      const entries = history.map((copy) => ({ entryId: newId(), current: true, copy }));
      const bottle = { bottleId, owner: accountOf(owner), wine, vintageMissing, sizeMl, sealed: true, history: entries };
      bottles.set(bottleId, bottle);
      return { bottleId, entryIds: entries.map(({ entryId }) => entryId) };
    },
    reader: (accountId) => ({
      run: (request) => settled(() => run(accountId, request)),
      read: (async (query: MarketQuery) => settled(() => read(accountId, query))) as MarketPort["read"],
    }),
    async useBottle(bottleId) {
      const bottle = bottles.get(bottleId)!;
      bottle.sealed = false;
      const listing = liveListing(bottle);
      if (!listing || listing.bottleGone) return;
      closeOffers(listing, { accepted: false, notice: true });
      listing.bottleGone = true;
      notify(listing.seller, "listing_flagged", listing);
    },
    async linkWine(bottleId, wine, vintageMissing = false) { Object.assign(bottles.get(bottleId)!, { wine, vintageMissing }); },
    async correctYear(bottleId, wine, vintageMissing = false) {
      const bottle = Object.assign(bottles.get(bottleId)!, { wine, vintageMissing });
      const listing = liveListing(bottle);
      if (listing) correctWine(listing, wineOf(wine));
    },
    async dropEntry(entryId) { for (const { history } of bottles.values()) for (const entry of history) if (entry.entryId === entryId) entry.current = false; },
    async block(by, of) {
      flip(blocks, pair(by, of), true);
      for (const listing of listings.values()) {
        const buyer = listing.seller.accountId === by ? of : listing.seller.accountId === of ? by : null;
        if (buyer) closeOffers(listing, { accepted: true, notice: false, of: accountOf(buyer) });
      }
    },
    async unblock(by, of) { flip(blocks, pair(by, of), false); },
    async mute(by, of) { flip(mutes, pair(by, of), true); },
    async set(accountId, standing) { Object.assign(accountOf(accountId), standing); },
    async leave(accountId) {
      const me = accountOf(accountId);
      for (const listing of listings.values()) {
        closeOffers(listing, { accepted: true, notice: false, of: listing.seller === me ? undefined : me });
        if (listing.seller !== me) continue;
        Object.assign(listing, { outcome: listing.outcome ?? "taken_down", deleted: true, price: null, note: null, history: [], historyIds: [] });
      }
      for (const enquiry of enquiries.values()) if (enquiry.buyer === me) Object.assign(enquiry, { deleted: true, words: "" });
      me.joined = false;
    },
    async hide(kind, id, isOn = true) { flip(hidden, pair(kind, id), isOn); },
    async switchKind(kind, on) { flip(off, kind, !on); },
    async leaveChat(chatId) { closeChat(chatId); },
    async expire(listingId) { listings.get(listingId)!.expiresAt = now(); },
    async notices(accountId) { return noticesOf(accountId); },
  };
}
