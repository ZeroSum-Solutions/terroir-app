import { z } from "zod";

import { personSchema } from "@/domains/pilot/people/port";
import { costCurrencySchema } from "@/domains/pilot/receiving/cost";
import { hasLoneSurrogate } from "@/domains/pilot/receiving/text-rules";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import { LISTING_STATES } from "./rules";

/**
 * Market port, lane L13: listings, enquiries and offers between two members. It is also the request to lane S for the
 * `market_listings` migration, which comes after wine pages, bottle history and conversations. `./rules` holds the decisions as
 * plain functions. What the database must hold and do beyond the types here:
 *
 * Whose. A listing belongs to the member who made it, an enquiry to the member who asked. Rows hold the member id, never the
 *   actor id. Nobody lists as a producer page, a club or a restaurant.
 * The bottle. One of the caller's own, by the rule in `bottles/port.ts`, never a restaurant's, also when the caller works there or
 *   owns it. It is sealed and not retired. A bottle has at most one listing that hasn't ended. A listing changes no stock, and ending
 *   one doesn't either: a sold bottle stays in its owner's collection, and nothing here takes it out. Readers never get the bottle's id.
 * The wine. Each save takes the page that the owner linked the bottle's wine to, and on it the bottle's
 *   own vintage (`linked_wine`, Wines), so a listing can't claim another wine than the bottle. A new listing says which
 *   wine its form showed, only so that another one is refused and never listed unseen. The listing keeps the two ids. A read
 *   names them with `name_wine`. When that answers null, because a moderator hid the page, `browse` leaves the listing out, and nobody asks,
 *   offers or accepts on it: MARKET_NOT_NOW. The page may lack
 *   the bottle's own vintage: then the listing would show none, and `vintageMissing` tells the seller before they list it.
 * A price is what the seller asks, as they gave it. Nothing compares, converts, sums or suggests prices, and no list is sorted or
 *   filtered by one. No amount here is ever paid, held or owed through Terroir, and no table may gain a column that says so.
 * Shared history. The seller ticks entries of the bottle's private history. Each save copies them onto the listing from
 *   `bottle_history_items` (Bottles). Nothing else reads the history, and a reader gets the copy alone. That function answers whole
 *   entries, as their owner sees them. The copy takes only what `sharedHistorySchema` names: never a place, a cost, a receipt's
 *   note or number of bottles, an operation key, a version, or words that a correction replaced.
 * Changing a listing. An offer is for the listing as the buyer read it. So a change that readers can see adds one to
 *   `listingVersion` and closes the offers that wait. The wine changed only if `wine_now` of the stored pair isn't the new pair: when
 *   two pages merge, readers see no change. Every save starts the `LISTING_DAYS` again, also one that changes nothing.
 * A corrected year. When the owner corrects the year of a wine they recorded (`collection_year_corrections`, Bottles), each listing of
 *   its bottles that hasn't ended takes the pair that a save would take now, in the same transaction. Where a save would find none, because
 *   no page is linked any more or a moderator hid it, the listing keeps its page and loses the vintage. If the two ids then aren't what
 *   they were, the rule above holds: one more version, and the offers that wait are closed. An accepted offer stays accepted and is marked
 *   `wineChanged`, because the buyer said yes to another year. The days don't start again. A listing never stops anyone from putting their
 *   own record right.
 * Enquiries. One for each buyer on a listing. Its words stay here alone, because an enquiry is reported as its own kind. It opens no
 *   chat: a buyer could use that to get past a no in Inbox. The seller's first answer does, by `answer_enquiry` or `accept_offer`,
 *   with `open_chat` (Inbox) in the same transaction. That gives the one chat of the two, and the rest is said there. Answering the
 *   same enquiry again opens nothing, or a seller could get past the buyer's no in the same way: there only an offer that the buyer
 *   made opens a chat again. Another enquiry is a yes of its own, also one from before the buyer left the chat.
 * Offers hold an amount and no words: there is no kind to report an offer by. At most one of a buyer's offers on a listing is
 *   waiting or accepted. A new one takes the place of the one that waits, which counts as withdrawn.
 * Agreement. The seller accepts one offer under the listing's lock. Then every other offer that waits is closed and the listing
 *   is off show. That is the end of it here: `MARKET_TERMS` says who does the rest. Each side agrees to the wording of that moment,
 *   the buyer with the offer and the seller with the yes. The offer keeps the version of each, and the two can differ. When the
 *   buyer takes the accepted offer back or the seller opens the listing again, the offer no longer counts and the listing is what
 *   `listingState` says. Once a listing has ended, nothing changes the offers on it any more.
 * What ends things. Each in the transaction that causes it, so none can be missed:
 *   - The bottle is opened, finished or retired: a trigger on `physical_bottles` marks its listing that hasn't ended and closes
 *     the offers that wait. It looks at `status` and `retired` only, because a move or a pour changes nothing here. An accepted offer
 *     stays accepted. An ended listing never tells of the bottle again. A bottle that is put back takes no mark away. The trigger
 *     never refuses: a listing must not stop anyone from recording what they did with their own bottle. Readers never learn why it went.
 *   - One of the two blocks the other: their offers to each other are closed, waiting or accepted. Unblocking brings none back.
 *   - The seller leaves: offers on their listings that haven't ended are closed, waiting or accepted. Then all their listings end,
 *     lose their words, price and history, and count as deleted, so they open for nobody.
 *   - The buyer leaves: their offers are closed the same way, and their enquiries lose their words and count as deleted. The rows
 *     stay, for those offers and for `is_party`. Reports keep their own copies.
 *   A withdrawn consent, a suspension and a moderator's hide end nothing. They count each time somebody reads or acts. A seller can
 *   still accept the offer of a suspended buyer: a refusal would tell of the suspension, and the listing can be opened again.
 * Taking back. `end_listing`, `withdraw_offer` and `decline_offer` go by the caller's own row alone. Age, consent, suspension, a
 *   switch, an allowance, a hidden item or a block never stops one. Every other command asks `assert_can_act` with its action and
 *   kind in `MARKET_ACTS`, `reopen_listing` too, because it shows the listing to everyone again. Ending a listing also takes its note
 *   and history from all readers but the seller and a buyer whose offer stays accepted. The row keeps them, for a report.
 * Locks. The caller's account, then the pair (`lock_pair`), then the bottle, then the listing, several listings in order of id, and
 *   then what `open_chat` locks, and last the notices of everyone told, in order of member id. Everything under a listing changes only
 *   while that listing is locked. Of Market's commands only `save_listing` locks the bottle. Those on offers go by the mark that the
 *   trigger left. That trigger holds the bottle already, so it keeps this order. With the first listed bottle that a transaction
 *   retires, it locks all listings of that seller that haven't ended, in order of id. So one that retires several, lot by lot as
 *   `pilot_commit_count` does, may lock more bottles after them. That is safe: whoever lists a bottle has to take the right
 *   to the collection (`scope_grants`) before it, and that transaction holds the right. A corrected year reaches the listings by a trigger for each statement
 *   that adds corrections. It locks them in order of id, and crosses no `save_listing`, because both take that same right first.
 * Notices. `MARKET_NOTICES` go out through `notify` (Inbox), each about the listing and opening it. `enquiry_received` and
 *   `offer_received` also give the buyer as `p_by`, so that Inbox can hold back those of people whom the seller muted. The others give
 *   null there. When a buyer takes back an offer that waits, `forget_notice` takes its `offer_received` out of the seller's list. When
 *   a block or a leaving ends an offer nobody gets a notice.
 * Refusals of Bottles and Inbox never reach a caller under their own names. BOTTLES_ENTRY_CHANGED is MARKET_HISTORY_CHANGED here.
 *   BOTTLES_NOT_FOUND and INBOX_NOT_FOUND are MARKET_NOT_FOUND.
 *
 * To `authenticated`, by the verified token. Commands take (p_operation_key uuid, p_command jsonb) and answer `marketResultSchema`:
 *   save_listing (create, change), end_listing (end, reopen), send_enquiry, answer_enquiry, make_offer, settle_offer (withdraw,
 *   accept, decline). Reads answer the body of their view: read_listings(p_wine uuid, p_seller uuid, p_after text),
 *   read_listing(p_listing uuid), read_my_listings(p_after text), read_enquiries(p_side text, p_listing uuid, p_after text),
 *   read_enquiry(p_enquiry uuid), read_bottle_to_list(p_bottle uuid). There is no `public_*` function: a visitor never sees a listing.
 * Helpers that the migration replaces to add its two kinds, `listing` and `listing_enquiry`, both switched off at first:
 *   can_see and could_open go by `./rules`. item_facts gives a listing's wine, price, words and shared history as its words, and an
 *   enquiry's own words. is_party says yes for the seller and everyone who asked about the listing, and for both sides of an enquiry.
 */
export { canReportEnquiry, canReportListing, canSeeEnquiry, canSeeListing, listingState, sellerSteps } from "./rules";
export type { EnquirySeen, ListingFacts, ListingSeen, ListingState, SellerStep } from "./rules";

const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** Always UTC, always microseconds, as in `people/port.ts`. */
const at = z.string().datetime({ precision: 6 });
const count = z.number().int().min(0).max(1_000_000_000);
const listingVersion = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
/** A person's words, by the same rule as a report's note in `safety/port.ts`. */
const words = z.string().trim().min(1).max(1000)
  .refine((text) => !hasLoneSurrogate(text) && !/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(text));

export const LISTING_DAYS = 30;
export const HISTORY_MAX = 20;
export const MARKET_PAGE = 50;
/** The rows this migration adds to `write_allowances`: how often one person may do a thing in a rolling hour. */
export const MARKET_HOURLY_ALLOWANCES = { listing: 20, enquiry: 20, offer: 30, answer: 60 } as const;
/** What each command that adds or changes something asks `assert_can_act`: its action, and the kind whose switch must be on. */
export const MARKET_ACTS = {
  create_listing: { action: "listing", kind: "listing" }, change_listing: { action: "listing", kind: "listing" },
  reopen_listing: { action: "listing", kind: "listing" },
  enquire: { action: "enquiry", kind: "listing_enquiry" }, make_offer: { action: "offer", kind: "listing_enquiry" },
  answer_enquiry: { action: "answer", kind: "listing_enquiry" }, accept_offer: { action: "answer", kind: "listing_enquiry" },
} as const satisfies Partial<Record<MarketCommand["kind"], { action: keyof typeof MARKET_HOURLY_ALLOWANCES; kind: "listing" | "listing_enquiry" }>>;
/**
 * Who gets which notice, by the kinds in Inbox's list. `listing_flagged`: the bottle was opened, finished or retired.
 * `agreement_ended`: the buyer took back an accepted offer. Taking back one that waits tells nobody. `offer_closed`: something else
 * ended the offer, but never a block or a leaving.
 */
export const MARKET_NOTICES = {
  seller: ["enquiry_received", "offer_received", "agreement_ended", "listing_flagged"], buyer: ["offer_accepted", "offer_declined", "offer_closed"],
} as const;
/** The wording that each side agrees to. Test text until the owner supplies the real one. A new wording gets a new version. */
export const MARKET_TERMS = {
  version: "market-terms-test-1",
  words: "The seller handles the sale. The two of you settle the rest yourselves and finish the sale outside Terroir. Terroir takes no money, holds no bottle and sends nothing.",
} as const;

/** Whole minor units as digits, so no amount passes through a float: 18000 is 180.00 EUR, or 18,000 JPY. */
export const priceSchema = z.strictObject({ amountMinor: z.string().regex(/^[1-9][0-9]{0,11}$/), currency: costCurrencySchema });
export type Price = z.infer<typeof priceSchema>;

/* ---------------------------------------------------------------- Commands: the body of POST /api/pilot/market */

const outcome = z.enum(["finished", "taken_down"]);
const terms = z.string().regex(/^[a-z0-9-]{1,40}$/);
const details = {
  /** Null: the seller names no price and waits for offers. */
  price: priceSchema.nullable(),
  note: words.nullable(),
  /** The entries of the bottle's history to show. Readers get them in the history's own order. */
  historyIds: z.array(id).max(HISTORY_MAX).refine((ids) => new Set(ids).size === ids.length),
};
/**
 * Beside each command stand its refusals, in the order they are asked. Before them come `assert_can_act`, for a command in
 * `MARKET_ACTS`, and then MARKET_NOT_FOUND: what the command names isn't there or isn't the caller's to act on, or, for a command in
 * `MARKET_ACTS`, the caller can't see it.
 */
export const marketCommandSchema = z.discriminatedUnion("kind", [
  /** `wine`: the one that the form showed. MARKET_BOTTLE_GONE, MARKET_BOTTLE_LISTED, MARKET_WINE_NEEDED, MARKET_LISTING_CHANGED: the bottle
   * is linked to another wine now, and MARKET_HISTORY_CHANGED: an entry isn't on the bottle, or its owner corrected it or took it back. */
  z.strictObject({ kind: z.literal("create_listing"), bottleId: id, wine: z.strictObject({ wineId: id, editionId: id.nullable() }), ...details }),
  /**
   * Also lists an expired one again. `seenVersion` is the listing's as the page showed it.
   * MARKET_NOT_NOW, MARKET_LISTING_CHANGED, MARKET_WINE_NEEDED, MARKET_HISTORY_CHANGED.
   */
  z.strictObject({ kind: z.literal("change_listing"), listingId: id, seenVersion: listingVersion, ...details }),
  /**
   * `finished`: the seller says that the sale went through, and the accepted offer stays accepted. `taken_down`: no sale, and every
   * offer that waits or is accepted is closed. An ended listing never opens again. The bottle can be listed anew.
   * `acceptedOfferId`: the agreement that the seller saw, or null. If it isn't the one that stands now, MARKET_NOT_NOW.
   */
  z.strictObject({ kind: z.literal("end_listing"), listingId: id, outcome, acceptedOfferId: id.nullable() }),
  /** The agreement fell through. The accepted offer is closed, and those that were closed for it don't come back. MARKET_NOT_NOW. */
  z.strictObject({ kind: z.literal("reopen_listing"), listingId: id, acceptedOfferId: id }),
  /** MARKET_SELF, then `can_contact` for the seller, whose no is MARKET_NOT_FOUND, then MARKET_ENQUIRED. */
  z.strictObject({ kind: z.literal("enquire"), listingId: id, words }),
  /**
   * The seller's yes to a chat with the buyer, whatever became of the listing. It says nothing by itself. Doing it again gives the
   * same chat id and opens nothing. A no of `can_contact` for the buyer is MARKET_NOT_FOUND.
   */
  z.strictObject({ kind: z.literal("answer_enquiry"), enquiryId: id }),
  /**
   * The buyer's own enquiry. The buyer must still see its listing, and a no of `can_contact` for the seller is MARKET_NOT_FOUND.
   * `seenVersion` is the listing's, so nobody offers on words that changed. MARKET_NOT_NOW, MARKET_LISTING_CHANGED,
   * MARKET_TERMS_CHANGED, and MARKET_REQUEST_INVALID for another currency than the listing's price has.
   */
  z.strictObject({ kind: z.literal("make_offer"), enquiryId: id, seenVersion: listingVersion, price: priceSchema, terms }),
  /** The buyer's own, waiting or accepted. MARKET_OFFER_GONE. */
  z.strictObject({ kind: z.literal("withdraw_offer"), offerId: id }),
  /**
   * The seller must still see the enquiry and its listing, and a no of `can_contact` for the buyer is MARKET_NOT_FOUND.
   * MARKET_OFFER_GONE, MARKET_NOT_NOW, MARKET_TERMS_CHANGED.
   */
  z.strictObject({ kind: z.literal("accept_offer"), offerId: id, terms }),
  /** MARKET_OFFER_GONE. */
  z.strictObject({ kind: z.literal("decline_offer"), offerId: id }),
]);
export type MarketCommand = z.infer<typeof marketCommandSchema>;

/**
 * `accountId` is the account whose page it is: it can only stop the command, never choose whose it is. The same key with the same
 * command gives the first answer again with `replayed: true`. The same key with another command is MARKET_KEY_CONFLICT.
 */
export const marketRequestSchema = z.strictObject({ version: z.literal(1), accountId: id, operationKey: id, command: marketCommandSchema });
export type MarketRequest = z.infer<typeof marketRequestSchema>;

const answered = { version: z.literal(1), operationKey: id, replayed: z.boolean() };
const saved = { ...answered, listingId: id, listingVersion, expiresAt: at };
/** Ids and dates only. An answer is kept for replays, so it must not keep words that a person has since taken down. */
export const marketResultSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...saved, kind: z.literal("create_listing"), bottleId: id }),
  z.strictObject({ ...saved, kind: z.literal("change_listing") }),
  z.strictObject({ ...answered, kind: z.enum(["end_listing", "reopen_listing"]), listingId: id }),
  z.strictObject({ ...answered, kind: z.literal("enquire"), listingId: id, enquiryId: id }),
  z.strictObject({ ...answered, kind: z.literal("answer_enquiry"), enquiryId: id, chatId: id }),
  z.strictObject({ ...answered, kind: z.literal("make_offer"), enquiryId: id, offerId: id }),
  z.strictObject({ ...answered, kind: z.literal("accept_offer"), offerId: id, chatId: id }),
  z.strictObject({ ...answered, kind: z.enum(["withdraw_offer", "decline_offer"]), offerId: id }),
]);
export type MarketResult = z.infer<typeof marketResultSchema>;

/** Whether an answer proves that this request was carried out. Any other answer leaves the outcome unknown. */
export function matchesMarketResult({ operationKey, command }: MarketRequest, result: MarketResult): boolean {
  const about = (name: "bottleId" | "listingId" | "enquiryId" | "offerId") =>
    !(name in command) || (command as Record<string, unknown>)[name] === (result as Record<string, unknown>)[name];
  return result.operationKey === operationKey && result.kind === command.kind
    && about("bottleId") && about("listingId") && about("enquiryId") && about("offerId");
}

/* ---------------------------------------------------------------- Reads: the query of GET /api/pilot/market */

/** The database takes no NUL. */
const after = z.string().min(1).max(200).refine((mark) => !mark.includes("\u0000")).optional();
export const marketQuerySchema = z.discriminatedUnion("view", [
  /**
   * Listings on show, newest `listedAt` first: a change or a renewal never moves one up. `wineId` is a wine page,
   * by any id it has had (`wine_ids`, Wines). People whom the reader muted are left out, unless `sellerId` asks for that person.
   */
  z.strictObject({ view: z.literal("browse"), wineId: id.optional(), sellerId: id.optional(), after }),
  z.strictObject({ view: z.literal("listing"), id }),
  /** The reader's own listings in every state, newest first. It never asks for an age, as any own things. */
  z.strictObject({ view: z.literal("mine"), after }),
  /**
   * The reader's own enquiries (`buying`), newest first, for which no age is asked, or those that reached them (`selling`). In
   * `selling`, people whom the reader muted are left out, unless `listingId` asks for one listing. A listing that isn't the reader's
   * or doesn't exist gives an empty page there.
   */
  z.strictObject({ view: z.literal("enquiries"), side: z.enum(["buying", "selling"]), listingId: id.optional(), after }),
  z.strictObject({ view: z.literal("enquiry"), id }),
  /** For the page that starts a listing: what one of the reader's own bottles would be listed as. */
  z.strictObject({ view: z.literal("bottle"), id }),
]);
export type MarketQuery = z.infer<typeof marketQuerySchema>;

/** Words already stored. A read never refuses them, so one odd row can't close a page. */
const storedWords = z.string();

/** The answer of `name_wine`, as every lane names a wine. After two pages merge it names the one that stayed. */
export const listedWineSchema = z.strictObject({
  wineId: id, editionId: id.nullable(), producer: storedWords, name: storedWords,
  vintage: z.union([z.number().int(), z.literal("non_vintage")]).nullable(), style: storedWords.nullable(),
});
/**
 * One entry of the bottle's history as the seller chose to show it, in the words of `bottles/port.ts`. A page always shows which of
 * the two it is, and `confidence` says so:
 *   null   Terroir recorded it, and `words` is null too. `kind` is the entry's, `source` its `ENTRY_SOURCES`, and `when` the day it was recorded, in UTC.
 *   given  the owner says it. All five are those of the claim's `said`. `when` is a year, a month or a day, or null for not known.
 * It has no id, so a reader can't tell two copies of one entry on two listings.
 */
export const sharedHistorySchema = z.strictObject({
  kind: z.string().regex(/^[a-z_]{1,40}$/), source: z.string().regex(/^[a-z_]{1,40}$/),
  when: z.string().regex(/^\d{4}(-\d\d){0,2}$/).nullable(), words: storedWords.nullable(), confidence: z.string().regex(/^[a-z_]{1,40}$/).nullable(),
}).refine(({ words: said, confidence }) => said === null || confidence !== null);

const cardShape = {
  listingId: id, sizeMl: z.number().int().min(50).max(30000), price: priceSchema.nullable(),
  /** Null: a moderator removed the wine's page. */
  wine: listedWineSchema.nullable(),
  /** Only the seller ever reads `paused`. */
  seller: personSchema, state: z.enum(LISTING_STATES), listedAt: at, expiresAt: at,
  /** Beside the state, because an agreement outlasts the bottle and both sides must know. */
  bottleGone: z.boolean(),
};
const listingCardSchema = z.strictObject(cardShape);
export type ListingCard = z.infer<typeof listingCardSchema>;
/**
 * For the seller alone. `hidden`: by a moderator. Then the listing opens for nobody, but it stays in `mine`, so it can be ended.
 * The two numbers count what `enquiries` shows for this listing. Without a current age answer both are 0, so the page asks for it and
 * doesn't show them.
 */
const ownSchema = z.strictObject({
  bottleId: id, hidden: z.boolean(), outcome: outcome.nullable(), enquiries: count, waitingOffers: count,
  /** The offer that the seller accepted, also when its enquiry doesn't open for them. */
  acceptedOfferId: id.nullable(),
});

/** `closed`: something else ended it. The listing's state usually says what. No answer names a block, but a buyer can work one out, as in Safety. */
export const OFFER_STATES = ["waiting", "accepted", "declined", "withdrawn", "closed"] as const;
const offerSchema = z.strictObject({
  offerId: id, price: priceSchema, state: z.enum(OFFER_STATES), madeAt: at, settledAt: at.nullable(),
  /** The seller corrected the year of the wine after they had accepted it. Both sides must know, as with `bottleGone`. */
  wineChanged: z.boolean(),
}).refine(({ state, settledAt, wineChanged }) => (state === "waiting") === (settledAt === null) && !(state === "waiting" && wineChanged));
/**
 * `listing` is null while the reader can't see it: hidden or paused, its seller left, withdrew consent or stands behind a block, or
 * the reader has no current age answer. `buyer` is the reader on the buying side. `chatId` is the chat that the seller's yes opened,
 * for `/pilot/inbox/chat?id=`, and null until then. Inbox says whether it still opens. `offer` is the latest. `hidden`: a moderator hid the buyer's own enquiry. Then it opens for nobody and its
 * words are gone, but it stays in the buyer's list, so that its offer can be taken back.
 */
const enquirySchema = z.strictObject({
  enquiryId: id, listingId: id, side: z.enum(["buying", "selling"]), listing: listingCardSchema.nullable(), buyer: personSchema,
  hidden: z.boolean(), words: storedWords.nullable(), askedAt: at, chatId: id.nullable(), offer: offerSchema.nullable(),
}).refine(({ hidden, words: said, side }) => hidden === (said === null) && !(hidden && side === "selling"));
export type Enquiry = z.infer<typeof enquirySchema>;

/** `next` is opaque: send it back as `after` for the next page. */
const pageOf = <T extends z.ZodType>(row: T) => z.strictObject({ rows: z.array(row).max(MARKET_PAGE), next: z.string().min(1).max(200).nullable() });
/**
 * Every read, by the `view` the route takes. An account that hasn't joined gets PEOPLE_NOT_JOINED. The reader's own listings,
 * enquiries and bottles never need an age answer. For anything else, real or not, PEOPLE_AGE_NEEDED comes before MARKET_NOT_FOUND.
 * While listing is switched off, `bottle` is SAFETY_NOT_OPEN for every bottle, so nobody fills in a form that can't be sent.
 */
export const MARKET_VIEWS = {
  browse: pageOf(listingCardSchema),
  listing: z.strictObject({
    ...cardShape, listingVersion, note: storedWords.nullable(),
    /**
     * Empty means that the seller shows none, and the page says so. It never means that nothing is known against the bottle. Once the
     * listing has ended, `note` is null and this is empty for all but the seller and a buyer whose offer stays accepted.
     */
    history: z.array(sharedHistorySchema).max(HISTORY_MAX),
    /** For the seller. `historyIds` says which entries are shown now, for the form. One corrected or taken back since is still named, and a save refuses it. */
    own: ownSchema.extend({ historyIds: details.historyIds }).nullable(),
    /** The reader's own enquiry about it. */
    enquiryId: id.nullable(),
  }).refine(({ own, enquiryId }) => own === null || enquiryId === null),
  mine: pageOf(listingCardSchema.extend({ own: ownSchema })),
  enquiries: pageOf(enquirySchema),
  enquiry: enquirySchema,
  bottle: z.strictObject({
    bottleId: id, sizeMl: cardShape.sizeMl, wine: listedWineSchema.nullable(),
    /** The bottle has a vintage that its wine page lacks. `add_vintage` (Wines) adds it. */
    vintageMissing: z.boolean(),
    /** The first that holds, in the order `create_listing` asks. `wine_needed`: no page is linked, or a moderator hid it. */
    state: z.enum(["bottle_gone", "listed", "wine_needed", "ready"]), listingId: id.nullable(),
  }).refine(({ state, wine, listingId }) => (state === "listed") === (listingId !== null) && (state !== "ready" || wine !== null))
    .refine(({ vintageMissing, wine }) => !vintageMissing || (wine !== null && wine.vintage === null)),
} as const;
export type MarketView = keyof typeof MARKET_VIEWS;
export type MarketRead<V extends MarketView> = z.infer<(typeof MARKET_VIEWS)[V]>;
/** A read as the route answers it, with the signed-in account it was made for. */
export const marketViewAnswerSchema = <V extends MarketView>(view: V) =>
  z.strictObject({ version: z.literal(1), accountId: id, view: z.literal(view), body: MARKET_VIEWS[view] });

/* ---------------------------------------------------------------- Refusals */

const { SAFETY_REQUEST_INVALID, SAFETY_KEY_CONFLICT, SAFETY_NOT_FOUND } = SAFETY_REFUSALS;
/** Every refusal, with the status and the plain message a route answers. The database raises the code. */
export const MARKET_REFUSALS = {
  SETUP_AUTH_REQUIRED: SAFETY_REFUSALS.SETUP_AUTH_REQUIRED,
  SETUP_ACTOR_DISABLED: SAFETY_REFUSALS.SETUP_ACTOR_DISABLED,
  [ACCOUNT_CHANGED]: SAFETY_REFUSALS[ACCOUNT_CHANGED],
  /** `assert_can_act` gives these six, in this order. */
  PEOPLE_NOT_JOINED: SAFETY_REFUSALS.PEOPLE_NOT_JOINED,
  PEOPLE_AGE_NEEDED: SAFETY_REFUSALS.PEOPLE_AGE_NEEDED,
  PEOPLE_CONSENT_NEEDED: SAFETY_REFUSALS.PEOPLE_CONSENT_NEEDED,
  SAFETY_SUSPENDED: SAFETY_REFUSALS.SAFETY_SUSPENDED,
  SAFETY_NOT_OPEN: SAFETY_REFUSALS.SAFETY_NOT_OPEN,
  SAFETY_SLOW_DOWN: SAFETY_REFUSALS.SAFETY_SLOW_DOWN,
  MARKET_REQUEST_INVALID: SAFETY_REQUEST_INVALID,
  MARKET_KEY_CONFLICT: SAFETY_KEY_CONFLICT,
  /** One answer for missing, off show, hidden, private, blocked and somebody else's. */
  MARKET_NOT_FOUND: SAFETY_NOT_FOUND,
  MARKET_SELF: { status: 400, message: "This is your own listing." },
  MARKET_BOTTLE_GONE: { status: 409, message: "This bottle isn't sealed any more, so it can't be listed." },
  MARKET_BOTTLE_LISTED: { status: 409, message: "You already have a listing for this bottle." },
  MARKET_WINE_NEEDED: { status: 409, message: "This bottle isn't linked to a wine page that we can show. Link it to one first. Nothing was saved." },
  MARKET_HISTORY_CHANGED: { status: 409, message: "Something you chose to show was corrected or taken back since. Choose again what to show. Nothing was saved." },
  /** The version that the page showed isn't the listing's any more. */
  MARKET_LISTING_CHANGED: { status: 409, message: "This listing changed after you opened it. Nothing was saved. Look at it again." },
  /** The listing isn't in a state for this, by `listingState` and `sellerSteps`. */
  MARKET_NOT_NOW: { status: 409, message: "That can't be done to this listing now. Nothing was saved. Look at it again." },
  MARKET_ENQUIRED: { status: 409, message: "You already asked about this listing." },
  MARKET_OFFER_GONE: { status: 409, message: "That can't be done to this offer any more. Nothing was saved. Look at it again." },
  MARKET_TERMS_CHANGED: { status: 409, message: "The wording you agree to changed after you opened this page. Reload it and read it again. Nothing was saved." },
} as const satisfies Record<string, { status: number; message: string }>;
export type MarketRefusalCode = keyof typeof MARKET_REFUSALS;
export function isMarketRefusal(code: string): code is MarketRefusalCode {
  return Object.hasOwn(MARKET_REFUSALS, code);
}

/* ---------------------------------------------------------------- What the fake and the real adapter both provide */

export type MarketAnswer<T> = { ok: true; value: T } | { ok: false; refusal: MarketRefusalCode };
/** One signed-in person's way in. The session says who is asking; no method takes an actor. A fault that is not a refusal is thrown. */
export interface MarketPort {
  run(request: MarketRequest): Promise<MarketAnswer<MarketResult>>;
  read<Q extends MarketQuery>(query: Q): Promise<MarketAnswer<MarketRead<Q["view"]>>>;
}
