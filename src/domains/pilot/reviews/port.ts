import { z } from "zod";

import { audienceSchema, memberIdSchema, personSchema, type Audience } from "@/domains/pilot/people/port";
import { hasLoneSurrogate } from "@/domains/pilot/receiving/text-rules";
import { CATALOGS, confidenceSchema, editionIdSchema, namedWineSchema, pickedWineSchema, wineIdSchema } from "@/domains/pilot/wines/port";
import { SETUP_REFUSALS } from "@/domains/setup/onboarding-contract";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { AVERAGE_FROM } from "./rules";

/**
 * Reviews port, lane L8: what members say about a wine, and what outside sources said. It is also the request to lane S for
 * the Reviews migration, which comes after Wines'. `./rules` holds the sums and the choices as plain functions. What the
 * database must hold and do beyond the types here:
 *
 * One review. A member has one current review per wine and vintage. "Vintage not given" (`editionId` null) counts as a vintage
 *   of its own. A row holds the member id that wrote it and the page and edition ids it was written with.
 * Merged pages. After a merge one member id can have two reviews of the same wine and vintage. Of those that aren't deleted, the
 *   one saved last is current. The older ones are set aside: nobody else sees them and they count nowhere. Which ones belong
 *   together goes by the member id that wrote them, `wine_ids` and `wine_edition_ids`, and "not given" only with "not given", also
 *   while a moderator hides the page. So a review under an earlier profile is never set aside by one under a later profile, nor
 *   deleted with it. This is worked out on each read and never written, and before audience, hiding and consent are looked at:
 *   otherwise making the newer one private would show the older one again.
 * Hidden pages. A save, `add_statement` and the `wine` and `statements` reads answer WINES_NOT_FOUND when `wine_now` gives no row.
 *   A delete and `withdraw_statement` never ask it. `person` leaves the review out, and `mine` keeps it, without the wine.
 * Who sees one. `can_see(viewer, 'wine_review', review)` is Safety's `canSee` with the review's own audience. To everyone but
 *   its writer it also says no when the review is set aside, or when its wine page is hidden. The kind lands switched off, with
 *   its matrix rows. "Own" goes by the actor, so a person who left and joined again can still see and delete what they wrote
 *   before, and nobody else is told that it is the same person.
 * The desk. `could_open`, which a report asks, is Safety's `canReport` with the review's own audience, so nobody reports one that
 *   is for its writer alone. It says no in the same two cases as `can_see`. `is_party` is the writer, under any of their
 *   profiles, and whoever is on the team of a producer page that lists the wine: they may not judge what is said about their own
 *   wine. For `item_facts` the author is the writer, the words are `reviewWords`, and a review is deleted once `delete` emptied
 *   it, never because it has no note. A hide is about one review. Its writer can delete that and write another, and a moderator
 *   answers that with a suspension. After a merge a newer one from the other page is current and shows, although the older one is
 *   hidden.
 * Lists. `wine` and `person` hold current reviews of open pages only, for the writer too: the others are in `mine` alone. They
 *   leave out the reviews of a person the reader muted, except on that person's own page. Newest first, by the time of writing,
 *   then by id: no other ranking, and an edit moves nothing.
 * Totals are the same for every reader, also for one who can't see each review, and `isCounted` says what is in them. A review
 *   for followers or only for oneself is never in them, or the numbers would tell strangers what it says. A person has one voice
 *   in each: for the wine as a whole it is what they said last among those that count, whatever the vintage. `totalOf` has the sum.
 * Versions. Each save adds one. Only the writer reads the older ones.
 * Delete removes the stars and the words of every version, and of the reviews set aside behind it, so none of them comes back.
 *   Only the ids and times stay. A report keeps its own copy. No answer that is kept for a repeated request holds words either.
 *   What is kept with it is a digest of the command. Somebody with the database itself could work out from it the stars of a
 *   review that had no note. No role of the app may read it, so that is accepted.
 * Closing a profile, or turning its account off, keeps its reviews, as "Former member". They leave the totals, so nobody can
 *   join twice to count twice. They stay too when the account is deleted, and then nobody can delete them any more. The page
 *   where a person leaves has to say that before they do.
 * A producer's own wine. `byProducer` is `on_wine_team(member, page, since)` of the Producers migration: whether this member id
 *   was on the team of a producer page that listed the wine, at any moment from `since`, when the stars or the note last changed,
 *   until now. `page` may be any id of the wine, also one that was merged or is hidden: the function compares with `wine_ids` and
 *   never asks `wine_now`. `is_party` and REVIEW_OWN_WINE ask it too, for the open profile of the one who decides, with now as
 *   `since`. Until that migration it is always false. Leaving the team ends nothing, and neither does taking the wine off the
 *   page. Only a team whose claim a moderator found to be false doesn't count, for the past either: the label goes, and the review
 *   counts again. A later profile of the same person labels nothing older. The label says that the writer was on this producer's
 *   team when they wrote it or at some time after, not that they still are, and never names the page. It can come long after the
 *   save, so the form tells everyone, before their first save, that it comes to whoever is on that team now or later. Producers
 *   says the same where a person takes a place on a team.
 * Statements are the words or the rating of an outside source, on that source's own scale. They are never averaged, with
 *   each other or with members' stars. A moderator writes them. One is never changed: it is withdrawn and written again.
 *   Everybody who may see the wine page sees them. A wrong one is reported through the wine page, and withdrawn.
 */
export { AVERAGE_FROM, isCounted, isOnlyNarrower, reviewWords, starsInWords, totalOf } from "./rules";
export type { CountFacts, Said } from "./rules";

const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** Always UTC, always microseconds, as in `people/port.ts`. */
const at = z.string().datetime({ precision: 6 });
const one = z.literal(1);
/** Nine digits at most, which is what the database reads. */
const NUMBER_MAX = 999_999_999;
const rowVersion = z.number().int().min(1).max(NUMBER_MAX);
const count = z.number().int().min(0).max(NUMBER_MAX);

/** One star to five, in halves, kept as a whole number of half stars so that no sum is ever rounded on the way. */
export const HALF_STARS = { min: 2, max: 10 } as const;
export const halfStarsSchema = z.number().int().min(HALF_STARS.min).max(HALF_STARS.max);
export const REVIEW_NOTE_MAX = 2000;
export const STATEMENT_WORDS_MAX = 1000;
/** Line breaks (U+000A) are fine. Other control characters and broken text are refused, here and again in the database. */
const words = (max: number) => z.string().trim().min(1).max(max)
  .refine((text) => !hasLoneSurrogate(text) && !/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(text));
/** Words already stored. A read never refuses them, so one odd row can't close a page. */
const stored = z.string();

/** The row this migration adds to `write_allowances`: how many reviews one person may write or change in a rolling hour. */
export const REVIEW_HOURLY_ALLOWANCE = { review: 30 } as const;
export const REVIEW_PAGE = 20;

/** `count` is people. From `AVERAGE_FROM` on there is an average, in tenths of a star, a half rounded up: 38 is 3.8 stars. */
export const totalSchema = z.strictObject({ count, averageTenths: z.number().int().min(10).max(50).nullable() })
  .refine((total) => (total.averageTenths !== null) === (total.count >= AVERAGE_FROM));
export type Total = z.infer<typeof totalSchema>;

/* ---------------------------------------------------------------- Statements of outside sources */

/**
 * The sources that may be shown: only one whose licence is recorded in this repository. The database holds the same keys, and a
 * new one is a new migration. `scale` is the source's own.
 */
export const STATEMENT_SOURCES = {
  xwines: { ...CATALOGS.xwines, scale: { min: 1, max: 5 } },
  invented: { name: "Made-up source", url: null, licence: "Written for this test build", scale: { min: 0, max: 100 } },
} as const satisfies Record<string, { name: string; url: string | null; licence: string; scale: { min: number; max: number } }>;
export type StatementSource = keyof typeof STATEMENT_SOURCES;
export const statementSourceSchema = z.enum(Object.keys(STATEMENT_SOURCES) as [StatementSource, ...StatementSource[]]);

/** A day, only a month or only a year, as far as it is known: "1961-05-12", "1961-05" or "1961". Sorts as text. */
export const roughDateSchema = z.string().regex(/^(1[5-9]|20)\d\d(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/)
  .refine((text) => text.length < 10 || z.iso.date().safeParse(text).success);
/** The rating as the source wrote it, in text: "92" and "17.5" are never put on one scale. */
const ratingSchema = z.strictObject({ value: z.string().regex(/^\d{1,3}(\.\d{1,3})?$/), /** From how many ratings, if it is an average. */ ratings: count.min(1).nullable() });
const link = z.url({ protocol: /^https$/, hostname: z.regexes.domain }).max(500).refine((url) => !url.includes("@"));
const statement = {
  source: statementSourceSchema, /** To the very place where the source says it. */ link: link.nullable(),
  /** The words of the Wines port, here for how sure we are that the source said this about this wine and vintage. */
  confidence: confidenceSchema, rating: ratingSchema.nullable(),
  /** When the source said it. Null: not known, and shown as such. The database refuses a day that has not come yet. */
  saidOn: roughDateSchema.nullable(),
};

/* ---------------------------------------------------------------- Commands: the body of POST /api/pilot/reviews */

const wine = pickedWineSchema.shape;
export const reviewCommandSchema = z.discriminatedUnion("kind", [
  /**
   * Writes the caller's review of this wine and vintage, or changes it. `base` is the review the form was opened on, null
   * when there was none. If that is no longer so, it is REVIEW_STALE and nothing is lost: the form still holds the words.
   * Checked in this order: joined, the wine, `base`, hidden, then `assert_can_act(actor, 'review', 'wine_review')`. The last is
   * not asked when nothing changes (`unchanged`, which adds no version) or when `isOnlyNarrower` says yes: a person can always
   * show less. No audience is ever chosen for them.
   */
  z.strictObject({
    kind: z.literal("save"), ...wine, base: z.strictObject({ reviewId: id, version: rowVersion }).nullable(),
    halfStars: halfStarsSchema, note: words(REVIEW_NOTE_MAX).nullable(), audience: audienceSchema,
  }),
  /**
   * Never refused for age, consent, suspension, an allowance, a hidden review or a hidden wine page, nor after the profile was
   * closed. An account that is turned off gets SETUP_ACTOR_DISABLED, as for every command.
   */
  z.strictObject({ kind: z.literal("delete"), reviewId: id }),
  /**
   * These two are for moderators, with the first four answers of Safety's `reviewRefusal`. One who is on the team of a producer
   * page that lists the wine gets REVIEW_OWN_WINE.
   */
  z.strictObject({ kind: z.literal("add_statement"), ...wine, ...statement, words: words(STATEMENT_WORDS_MAX).nullable() }),
  z.strictObject({ kind: z.literal("withdraw_statement"), statementId: id }),
]).refine((command) => command.kind !== "add_statement" || isWholeStatement(command));
export type ReviewCommand = z.infer<typeof reviewCommandSchema>;
/** It has words or a rating, and the rating is on its source's scale. */
function isWholeStatement({ source, rating, words: said }: { source: StatementSource; rating: { value: string } | null; words: string | null }): boolean {
  if (rating === null) return said !== null;
  const { min, max } = STATEMENT_SOURCES[source].scale;
  return Number(rating.value) >= min && Number(rating.value) <= max;
}

/** `accountId` is the account the page shows. It can only stop the command (ACCOUNT_CHANGED), never choose whose it is. */
export const reviewRequestSchema = z.strictObject({ version: one, accountId: id, operationKey: id, command: reviewCommandSchema });
export type ReviewRequest = z.infer<typeof reviewRequestSchema>;

const answered = { version: one, operationKey: id, replayed: z.boolean() };
/** `unchanged`: it was already so. The same key with another command is REVIEW_KEY_CONFLICT. */
const outcome = z.enum(["done", "unchanged"]);
export const reviewResultSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...answered, kind: z.literal("save"), outcome, reviewId: id, reviewVersion: rowVersion }),
  z.strictObject({ ...answered, kind: z.literal("delete"), outcome, reviewId: id }),
  z.strictObject({ ...answered, kind: z.literal("add_statement"), statementId: id }),
  z.strictObject({ ...answered, kind: z.literal("withdraw_statement"), outcome, statementId: id }),
]);
export type ReviewResult = z.infer<typeof reviewResultSchema>;

/** Whether an answer proves that this request was carried out. Any other answer leaves the outcome unknown. */
export function matchesReviewResult({ operationKey, command }: ReviewRequest, result: ReviewResult): boolean {
  if (result.operationKey !== operationKey || result.kind !== command.kind) return false;
  if (command.kind === "delete") return "reviewId" in result && result.reviewId === command.reviewId;
  if (command.kind === "withdraw_statement") return "statementId" in result && result.statementId === command.statementId;
  return command.kind !== "save" || command.base === null || ("reviewId" in result && result.reviewId === command.base.reviewId);
}

/* ---------------------------------------------------------------- Reads: the query of GET /api/pilot/reviews */

const after = z.string().min(1).max(200).optional();
export const reviewQuerySchema = z.discriminatedUnion("view", [
  /** With `edition` one vintage, without it the wine as a whole, every vintage together. For signed-out people too. */
  z.strictObject({ view: z.literal("wine"), wine: wineIdSchema, edition: editionIdSchema.optional(), after }),
  /**
   * What one member wrote, for a reader to whom `can_see` opens that profile, signed out too. The member's own page never asks it:
   * it opens to them while a moderator hides their name as well.
   */
  z.strictObject({ view: z.literal("person"), member: memberIdSchema, after }),
  /**
   * The caller's own, every version, closed profiles too: a copy of their data. The version saved last comes first, then by review
   * id. With `review`, that one and those set aside behind it, and an empty page if it is deleted.
   */
  z.strictObject({ view: z.literal("mine"), review: id.optional(), after }),
  /** For signed-out people too. The dated ones first, newest first, then those without a date. */
  z.strictObject({ view: z.literal("statements"), wine: wineIdSchema, edition: editionIdSchema.optional(), after }),
]);
export type ReviewQuery = z.infer<typeof reviewQuerySchema>;

/** No answer says that a review counts which its label or its audience keeps out. Null: the reader isn't told the audience. */
const canCount = ({ counted, byProducer, audience }: { counted: boolean; byProducer: boolean; audience: Audience | null }) =>
  !counted || (!byProducer && audience !== "followers" && audience !== "only_me");

export const reviewSchema = z.strictObject({
  reviewId: id, wine: namedWineSchema, writer: personSchema, isMine: z.boolean(), halfStars: halfStarsSchema, note: stored.nullable(),
  writtenAt: at, /** When the stars or the note last changed, null if they never did. A change of audience doesn't move it. */
  editedAt: at.nullable(), byProducer: z.boolean(),
  /**
   * What `isCounted` says, so a page can tell why the numbers differ. For the wine as a whole a yes can still be a review that
   * doesn't speak for its writer, because they said something later about another vintage. A follower who may read a review can
   * work out from a no, as from the totals, that it is for followers only. That is accepted.
   */
  counted: z.boolean(),
  /** For the writer alone, who has to see which of their reviews are private. */ audience: audienceSchema.nullable(),
}).refine((review) => canCount(review) && !(review.counted && review.writer.state === "former"))
  .refine((review) => review.isMine === (review.audience !== null));
export type Review = z.infer<typeof reviewSchema>;

/**
 * The caller's current review of the wine and vintage asked for, under the open profile only, never an earlier one. One that a
 * moderator hid says nothing but that, and can only be deleted.
 */
export const ownReviewSchema = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("shown"), reviewId: id, version: rowVersion, halfStars: halfStarsSchema, note: stored.nullable(), audience: audienceSchema,
    writtenAt: at, savedAt: at, /** As in `reviewSchema`. */ byProducer: z.boolean(), counted: z.boolean(),
  }).refine(canCount),
  z.strictObject({ state: z.literal("hidden"), reviewId: id }),
]);
export type OwnReview = z.infer<typeof ownReviewSchema>;

/** `earlier`: a later version, or after a merge a later review, took its place. The words of a hidden review are in here too. */
const savedVersionSchema = z.strictObject({
  reviewId: id, version: rowVersion, wine: namedWineSchema.nullable(), halfStars: halfStarsSchema, note: stored.nullable(), audience: audienceSchema,
  savedAt: at, state: z.enum(["current", "earlier"]), hidden: z.boolean(), // `wine` is null while its page is hidden
  /** Written under a profile that is closed now. It can only be deleted. */ former: z.boolean(),
});
export const statementSchema = z.strictObject({ statementId: id, wine: namedWineSchema, ...statement, words: stored.nullable(), addedAt: at });
export type Statement = z.infer<typeof statementSchema>;

/** `next` is opaque: send it back as `after`. A page repeats and loses nothing when rows come or go in between. */
const pageOf = <T extends z.ZodType>(row: T) => ({ rows: z.array(row).max(REVIEW_PAGE), next: z.string().min(1).max(200).nullable() });
/** The page and the vintage that stand now, with their names. After a merge the ids differ from the ones asked for. */
const asked = { version: one, wine: namedWineSchema };
export const REVIEW_VIEWS = {
  /**
   * `accountId` is null when it was read as a visitor, as an account that has not joined does. `mine` goes by the vintage too:
   * for the wine as a whole it is the caller's review without a vintage. Every page repeats the totals and `mine`.
   */
  wine: z.strictObject({
    ...asked, view: z.literal("wine"), accountId: id.nullable(), totals: z.strictObject({ wine: totalSchema, /** Null for the wine as a whole. */ vintage: totalSchema.nullable() }),
    mine: ownReviewSchema.nullable(), ...pageOf(reviewSchema),
  }).refine((page) => (page.wine.editionId === null) === (page.totals.vintage === null))
    .refine((page) => page.accountId !== null || (page.mine === null && !page.rows.some((row) => row.isMine))),
  person: z.strictObject({ version: one, view: z.literal("person"), accountId: id.nullable(), memberId: memberIdSchema, ...pageOf(reviewSchema) }),
  mine: z.strictObject({ version: one, view: z.literal("mine"), accountId: id, ...pageOf(savedVersionSchema) }),
  statements: z.strictObject({ ...asked, view: z.literal("statements"), ...pageOf(statementSchema) }),
} as const;
export type ReviewView = keyof typeof REVIEW_VIEWS;
export type ReviewRead<V extends ReviewView> = z.infer<(typeof REVIEW_VIEWS)[V]>;

/* ---------------------------------------------------------------- Refusals */

/**
 * The refusals of this port. A command can also get WINES_NOT_FOUND and those of `assert_can_act` or of the desk, and a read
 * WINES_NOT_FOUND, PEOPLE_NOT_JOINED or PEOPLE_AGE_NEEDED. Those keep their own lane's words.
 */
export const REVIEW_REFUSALS = {
  SETUP_AUTH_REQUIRED: SETUP_REFUSALS.SETUP_AUTH_REQUIRED,
  SETUP_ACTOR_DISABLED: { status: 403, message: "This account is turned off, so nothing was changed." },
  [ACCOUNT_CHANGED]: { status: 409, message: "Someone else is signed in on this device now, so nothing was saved." },
  REVIEW_REQUEST_INVALID: { status: 400, message: "Something in this request isn't right. Nothing was saved." },
  REVIEW_KEY_CONFLICT: { status: 409, message: "This request was already used for something else. Nothing new was saved." },
  /** One answer for missing, hidden, private, blocked and somebody else's. */
  REVIEW_NOT_FOUND: { status: 404, message: "We can't find that. It may have been removed." },
  REVIEW_STALE: { status: 409, message: "Your review of this wine changed after you opened this page. Nothing was saved. Look at it again." },
  REVIEW_HIDDEN: { status: 409, message: "A moderator hid your review, so it can't be changed. You can delete it." },
  REVIEW_OWN_WINE: { status: 403, message: "You work with this wine's producer, so another moderator has to do this." },
} as const satisfies Record<string, { status: number; message: string }>;
export type ReviewRefusalCode = keyof typeof REVIEW_REFUSALS;
export function isReviewRefusal(code: string): code is ReviewRefusalCode {
  return Object.hasOwn(REVIEW_REFUSALS, code);
}

/* ---------------------------------------------------------------- What the fake and the real adapter both provide */

/** `refusal` is a code from above, or one that the People, Safety or Wines lane names. */
export type ReviewAnswer<T> = { ok: true; value: T } | { ok: false; refusal: string };

/** Made for one reader, signed in or a visitor: no method takes an actor. A fault that is not a refusal is thrown. */
export interface ReviewsPort {
  run(request: ReviewRequest): Promise<ReviewAnswer<ReviewResult>>;
  read<Q extends ReviewQuery>(query: Q): Promise<ReviewAnswer<ReviewRead<Q["view"]>>>;
}

/**
 * FUNCTIONS. To `authenticated`, who is read from the verified token. Each answers its schema above exactly.
 *   save_wine_review, delete_wine_review, add_wine_statement, withdraw_wine_statement (p_operation_key, p_command) take the
 *     command. A known key is answered first. Each takes the account lock. A save then takes Safety's lock on the review and
 *     looks at hiding under it, so no change gets past a moderator who hides it at that moment.
 *   read_wine_reviews(p_wine, p_edition, p_after) and read_member_reviews(p_member_id, p_after) raise PEOPLE_NOT_JOINED or
 *     PEOPLE_AGE_NEEDED first, except for the caller's own page. read_my_reviews(p_review, p_after) asks for neither.
 *     An account that never had an actor has written nothing: an empty page from it, and REVIEW_NOT_FOUND for any review id,
 *     here and from delete_wine_review.
 * To `service_role` alone: public_wine_reviews, public_member_reviews (a visitor's answer, for everyone who isn't a member
 *   whose account is on) and public_wine_statements, which answers everybody, because a statement has no writer to block.
 * Internal: is_current_review(p_review), false for one that is set aside. Story asks it too.
 */
