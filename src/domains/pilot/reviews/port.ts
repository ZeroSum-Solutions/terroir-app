import { z } from "zod";

import { priceSchema } from "@/domains/pilot/market/port";
import { pageMarkSchema } from "@/domains/pilot/page-mark";
import { audienceSchema, NAME_FORBIDDEN, personSchema } from "@/domains/pilot/people/port";
import { hasLoneSurrogate } from "@/domains/pilot/receiving/text-rules";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { editionIdSchema, namedWineSchema, vintageSchema, wineIdSchema } from "@/domains/pilot/wines/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

/**
 * Reviews port, lane L8: what members think of a wine, and what they paid for it. It is also the request for migration 0222.
 * `./rules` holds the sums as plain functions. What the database must hold and do beyond the types here:
 *
 * A REVIEW is by one member about one wine page, and about one of its vintages or about none. Stars go by halves, from one to
 *   five, and are kept as 2 to 10. A person has one current review for each vintage, and one without. Writing again changes that
 *   one and keeps the earlier version, which only its writer can read. After a merge one person can have two for one vintage: the
 *   one that was written or changed last is current, and the other is in no list and no sum, only in its writer's `records`.
 * WHO READS IT goes by its audience, as for a post: `can_see` with the kind `wine_review`. A mute takes it out of lists.
 * THE RATING of a wine, or of one vintage, is the same for every reader, or a difference would tell of a block. It counts the current
 *   reviews for everyone and for members. Left out: one for followers or for its writer alone, one that a moderator hid, one whose writer left,
 *   is turned off or withdrew consent, and one by somebody who works or worked for the producer of the wine. That one is
 *   labelled. The average shows from `AVERAGE_FROM` reviews by as many people, so nobody can make one alone by rating five vintages.
 *   A review without a vintage counts for the wine and for no vintage.
 * WHO WORKS FOR THE PRODUCER: whoever has or had a place, under the member id that wrote the review, on a team of a page with the producer's name. A
 *   claim that was taken away never counts, as the producers' port asks. After a merge the producer's name on either page counts.
 * A PRICE is what a member saw or paid for one bottle of 750 ml: the amount, the currency, where, and the day. It holds no name for
 *   readers, only that a member added it, because a shop and a day tell where somebody was. So a block or a mute changes nothing,
 *   and everyone gets the same. A moderator sees who wrote a reported one. The kind is `wine_price`.
 * THE RANGE is the lowest and the highest price for each vintage and currency, seen in the last `PRICE_YEARS` years. No currency is
 *   turned into another. Older ones stay in the list.
 * TAKING BACK. `delete_review` and `delete_price` wipe the words and the numbers, and no switch, age, consent, suspension or allowance refuses them.
 *   A review goes with its earlier versions, and with the others that this person has for the same vintage since a merge. A profile that closes deletes all of them.
 * A COPY OF ONE'S DATA. `records` is for the file that a member can download: every review of theirs with every earlier version, and every price, except what they
 *   deleted. Also one that a moderator hid, one that only they can read, and one that a merge set aside. They are newest first, by when the review was first
 *   written or the price was added, then by id. A review's earlier versions stand right behind it, newest first. Each is a row of its own, so no page
 *   grows with the number of changes, and a review that is changed while the pages are read leaves no gap and comes only once. So a mark holds the version too, and 1 for a price.
 * MERGED PAGES. Ids that are asked for or stored go through `wine_now`, so they stand for the page and vintage as they are now.
 *   `records` alone gives the stored ids, beside the name as it is now.
 * NOT HERE YET: ratings from outside Terroir, which need a source with a licence, and reviews in a wine's story.
 */
export { averageOf, AVERAGE_FROM, countsInRating, PRICE_YEARS, rangesOf } from "./rules";
export type { CountFacts } from "./rules";

const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** Always UTC, always microseconds, as in `people/port.ts`. */
const at = z.iso.datetime({ precision: 6 });
const count = z.number().int().min(0);

export const REVIEW_TEXT_MAX = 2000;
export const SHOP_MAX = 120;
export const REVIEWS_PAGE = 20;
export const TOTALS_MAX = 20;
/** The rows this migration adds to `write_allowances`. */
export const REVIEWS_HOURLY_ALLOWANCES = { review: 30, price: 30 } as const;

/** Stars by halves: 2 is one star and 10 is five. */
export const halfStarsSchema = z.number().int().min(2).max(10);
const words = z.string().trim().min(1).max(REVIEW_TEXT_MAX)
  .refine((text) => !hasLoneSurrogate(text) && !/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(text));
/** A shop, a restaurant or a website, in one line. */
export const shopSchema = z.string().transform((text) => text.replace(/\s+/gu, " ").trim())
  .pipe(z.string().min(1).max(SHOP_MAX).refine((text) => /[\p{L}\p{Nd}]/u.test(text) && !NAME_FORBIDDEN.test(text) && !hasLoneSurrogate(text)));
export const FIRST_DAY = "2000-01-01";
/** The database refuses a day that hasn't begun anywhere yet. */
export const seenOnSchema = z.iso.date().refine((day) => day >= FIRST_DAY && day < "2100-01-01");

/* ---------------------------------------------------------------- Commands: the body of POST /api/pilot/reviews */

const wine = { wineId: wineIdSchema, /** Null: the vintage isn't known, or it is about the wine whatever the year. */ editionId: editionIdSchema.nullable() };
export const reviewsCommandSchema = z.discriminatedUnion("kind", [
  /** The whole review. The first one, or a change of the one there is. The same again is `unchanged`. */
  z.strictObject({ kind: z.literal("write_review"), ...wine, halfStars: halfStarsSchema, text: words.nullable(), audience: audienceSchema }),
  /** One's own alone: any other id is REVIEWS_NOT_FOUND. A second time is `unchanged`. */
  z.strictObject({ kind: z.literal("delete_review"), reviewId: id }),
  z.strictObject({ kind: z.literal("add_price"), ...wine, price: priceSchema, shop: shopSchema, seenOn: seenOnSchema }),
  z.strictObject({ kind: z.literal("delete_price"), priceId: id }),
]);
export type ReviewsCommand = z.infer<typeof reviewsCommandSchema>;

/**
 * `accountId` is the account the page shows: it can only stop the command (ACCOUNT_CHANGED). The same key with the same command
 * gives the first answer again with `replayed: true`. The same key with another command is REVIEWS_KEY_CONFLICT.
 */
export const reviewsRequestSchema = z.strictObject({ version: z.literal(1), accountId: id, operationKey: id, command: reviewsCommandSchema });
export type ReviewsRequest = z.infer<typeof reviewsRequestSchema>;

const answered = { version: z.literal(1), operationKey: id, replayed: z.boolean(), outcome: z.enum(["done", "unchanged"]) };
export const reviewsResultSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...answered, kind: z.enum(["write_review", "delete_review"]), reviewId: id }),
  z.strictObject({ ...answered, kind: z.enum(["add_price", "delete_price"]), priceId: id }),
]);
export type ReviewsResult = z.infer<typeof reviewsResultSchema>;
/** Whether an answer proves that this request was carried out. Any other answer leaves the outcome unknown. */
export function matchesReviewsResult({ operationKey, command }: ReviewsRequest, result: ReviewsResult): boolean {
  if (result.operationKey !== operationKey || result.kind !== command.kind) return false;
  if (command.kind === "delete_review") return "reviewId" in result && result.reviewId === command.reviewId;
  return command.kind !== "delete_price" || ("priceId" in result && result.priceId === command.priceId);
}

/* ---------------------------------------------------------------- Reads: the query of GET /api/pilot/reviews */

const after = pageMarkSchema.optional();
const ofWine = { wineId: wineIdSchema, editionId: editionIdSchema.optional(), after };
/** An address holds them as one text with commas. */
const wineIds = z.preprocess((ids) => (typeof ids === "string" ? ids.split(",") : ids), z.array(wineIdSchema).min(1).max(TOTALS_MAX).refine((ids) => new Set(ids).size === ids.length));

/** Every view but `records` is open to visitors after the age check, and to a member with a current age answer. */
export const reviewsQuerySchema = z.discriminatedUnion("view", [
  /** Of the wine whatever the vintage, or with an edition only those about that one. */
  z.strictObject({ view: z.literal("reviews"), ...ofWine }),
  z.strictObject({ view: z.literal("prices"), ...ofWine }),
  /** One member's reviews. Somebody who may not open that profile gets REVIEWS_NOT_FOUND. */
  z.strictObject({ view: z.literal("person"), memberId: id, after }),
  /** For a list of wines, such as search results. */
  z.strictObject({ view: z.literal("totals"), wineIds }),
  /** The reader's own, for a copy of their data. For a joined member alone. It asks for no age answer: the only words in it that aren't theirs are the wine's name. */
  z.strictObject({ view: z.literal("records"), after }),
]);
export type ReviewsQuery = z.infer<typeof reviewsQuerySchema>;

/** `average` is in stars, to one decimal. Null while too few people have rated. */
export const ratingSchema = z.strictObject({ count, average: z.number().min(1).max(5).nullable() });
export type Rating = z.infer<typeof ratingSchema>;
const ofVintage = { editionId: editionIdSchema.nullable(), /** Null: not known. */ vintage: vintageSchema.nullable() };
/** Words already stored. A read never refuses them, so one odd row can't close a page. */
const stored = z.string();
const review = {
  reviewId: id, ...ofVintage, halfStars: halfStarsSchema, text: stored.nullable(), writtenAt: at, changedAt: at.nullable(),
  /** The writer works or worked for the producer, so it isn't in the rating. */ byProducer: z.boolean(),
};
/** `own` is who may see it, told to its writer alone. */
export const reviewRowSchema = z.strictObject({ ...review, author: personSchema, own: audienceSchema.nullable() });
export type ReviewRow = z.infer<typeof reviewRowSchema>;
const ownReviewSchema = z.strictObject({
  ...review, audience: audienceSchema, /** A moderator hid it: only its writer still sees it, here and in `records`. */ hidden: z.boolean(),
  /** The newest 20 earlier versions, newest first. `at` is when each was written. */
  earlier: z.array(z.strictObject({ halfStars: halfStarsSchema, text: stored.nullable(), at })).max(20),
});
export type OwnReview = z.infer<typeof ownReviewSchema>;

const amount = priceSchema.shape.amountMinor;
const range = { currency: priceSchema.shape.currency, low: amount, high: amount, count: count.min(1) };
const vintageRangeSchema = z.strictObject({ ...ofVintage, ...range });
export type VintageRange = z.infer<typeof vintageRangeSchema>;
const wineRangeSchema = z.strictObject(range);
export type WineRange = z.infer<typeof wineRangeSchema>;
export const priceRowSchema = z.strictObject({ priceId: id, ...ofVintage, price: priceSchema, shop: stored, seenOn: z.iso.date(), /** The reader added it. */ own: z.boolean() });
export type PriceRow = z.infer<typeof priceRowSchema>;

/** The ids as they were written, also of a page that was merged or hidden since. `wine` is its name now, null for a page that a moderator hid. */
const about = { wineId: wineIdSchema, editionId: editionIdSchema.nullable(), wine: namedWineSchema.nullable(), /** A moderator hid this review or price. */ hidden: z.boolean() };
const recordSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("review"), reviewId: id, ...about, halfStars: halfStarsSchema, text: stored.nullable(), audience: audienceSchema, writtenAt: at, changedAt: at.nullable(),
    /** False: since a merge, another of theirs for this vintage that was written or changed later takes its place. Nobody else sees this one. */ current: z.boolean(),
  }),
  /** `at` is when it was written. Who could read it then isn't kept. */
  z.strictObject({ kind: z.literal("earlier_version"), reviewId: id, halfStars: halfStarsSchema, text: stored.nullable(), at }),
  z.strictObject({ kind: z.literal("price"), priceId: id, ...about, price: priceSchema, shop: stored, seenOn: z.iso.date(), addedAt: at }),
]);
export type ReviewsRecord = z.infer<typeof recordSchema>;

const next = z.string().min(1).max(200).nullable();
const standing = { wineId: wineIdSchema, editionId: editionIdSchema.nullable() };
export const REVIEWS_VIEWS = {
  /** Newest first by when each was first written. `mine` is the reader's own for exactly this vintage, or for none when the wine is asked for as a whole. */
  reviews: z.strictObject({ ...standing, rating: ratingSchema, mine: ownReviewSchema.nullable(), rows: z.array(reviewRowSchema).max(REVIEWS_PAGE), next }),
  /** Ranges from the newest vintage to the oldest, then non-vintage, then not known; of one vintage the currency with the most prices first. Rows by the day, newest first. */
  prices: z.strictObject({ ...standing, ranges: z.array(vintageRangeSchema).max(100), rows: z.array(priceRowSchema).max(REVIEWS_PAGE), next }),
  /** `wine` is null for a page that a moderator hid. */
  person: z.strictObject({ memberId: id, rows: z.array(z.strictObject({ ...reviewRowSchema.shape, wine: namedWineSchema.nullable() })).max(REVIEWS_PAGE), next }),
  /** In the order that was asked, under the ids that were asked. A wine that is hidden or not there is left out. `prices` covers every vintage, the currency with the most first. */
  totals: z.strictObject({ rows: z.array(z.strictObject({ wineId: wineIdSchema, rating: ratingSchema, prices: z.array(wineRangeSchema).max(7) })).max(TOTALS_MAX) }),
  records: z.strictObject({ rows: z.array(recordSchema).max(REVIEWS_PAGE), next }),
} as const;
export type ReviewsView = keyof typeof REVIEWS_VIEWS;
export type ReviewsRead<V extends ReviewsView> = z.infer<(typeof REVIEWS_VIEWS)[V]>;
/** A read as the route answers it. `accountId` is who is signed in, null for a visitor, who has no records. */
export const reviewsViewAnswerSchema = <V extends ReviewsView>(view: V) =>
  z.strictObject({ version: z.literal(1), accountId: id.nullable(), view: z.literal(view), body: REVIEWS_VIEWS[view] })
    .refine(({ accountId }) => accountId !== null || view !== "records");

/* ---------------------------------------------------------------- Refusals */

const {
  SETUP_AUTH_REQUIRED, SETUP_ACTOR_DISABLED, PEOPLE_NOT_JOINED, PEOPLE_AGE_NEEDED, PEOPLE_CONSENT_NEEDED, SAFETY_SUSPENDED, SAFETY_NOT_OPEN, SAFETY_SLOW_DOWN,
} = SAFETY_REFUSALS;
/** Every refusal, with the status and the plain message a route answers. The database raises the code as its message. */
export const REVIEWS_REFUSALS = {
  SETUP_AUTH_REQUIRED, SETUP_ACTOR_DISABLED, [ACCOUNT_CHANGED]: SAFETY_REFUSALS[ACCOUNT_CHANGED],
  PEOPLE_NOT_JOINED, PEOPLE_AGE_NEEDED, PEOPLE_CONSENT_NEEDED, SAFETY_SUSPENDED, SAFETY_NOT_OPEN, SAFETY_SLOW_DOWN,
  REVIEWS_REQUEST_INVALID: { status: 400, message: "Something in this request isn't right. Nothing was saved." },
  REVIEWS_KEY_CONFLICT: { status: 409, message: "This request was already used for something else. Nothing new was saved." },
  REVIEWS_NOT_FOUND: { status: 404, message: "We can't find that. It may have been removed." },
  /** One answer for a wine page that is missing or hidden, and for a vintage that isn't this wine's. */
  REVIEWS_WINE_NOT_FOUND: { status: 404, message: "We can't find that wine. It may have been removed." },
} as const satisfies Record<string, { status: number; message: string }>;
export type ReviewsRefusalCode = keyof typeof REVIEWS_REFUSALS;
export function isReviewsRefusal(code: string): code is ReviewsRefusalCode {
  return Object.hasOwn(REVIEWS_REFUSALS, code);
}

/* ---------------------------------------------------------------- What the fake and the real adapter both provide */

export type ReviewsAnswer<T> = { ok: true; value: T } | { ok: false; refusal: ReviewsRefusalCode };
/** Made for one reader, signed in or a visitor who has passed the age screen: no method takes an actor. A fault that is not a refusal is thrown. */
export interface ReviewsPort {
  run(request: ReviewsRequest): Promise<ReviewsAnswer<ReviewsResult>>;
  read<Q extends ReviewsQuery>(query: Q): Promise<ReviewsAnswer<ReviewsRead<Q["view"]>>>;
}

/**
 * THE FUNCTIONS OF THE MIGRATION. A command or a query is its JSON as above, after parsing.
 * To `authenticated`, who is read from the token: `write_wine_review(p_operation_key uuid, p_command jsonb)` for the first two commands,
 *   `write_wine_price` with the same arguments for the others, and `read_wine_reviews(p_query jsonb)`, which first raises
 *   PEOPLE_NOT_JOINED or PEOPLE_AGE_NEEDED.
 *   `read_wine_review_records(p_after text)` comes in a later migration and answers `records`. An account that is turned off gets SETUP_ACTOR_DISABLED
 *   and one without an open profile PEOPLE_NOT_JOINED. Nothing else refuses it: not age, consent, a suspension or a switch. A mark of another view is
 *   REVIEWS_REQUEST_INVALID. The two functions for the other views go on refusing `records`. Until it is there, the route answers SAFETY_NOT_OPEN.
 * To `service_role` alone: `public_wine_reviews(p_query jsonb)`, for a visitor and for an account that has not joined or is turned off.
 * Order of checks for `write_review` and `add_price`: the request, the account, a joined profile, the key, `assert_can_act` once after every lock,
 *   then the wine. LOCKS: the account, one's own profile, then the review or the price as a report and a decision lock it.
 */
