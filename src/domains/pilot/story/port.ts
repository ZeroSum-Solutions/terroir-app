import { z } from "zod";

import { eventTimeSchema } from "@/domains/pilot/clubs/port";
import { shownPhotosSchema } from "@/domains/pilot/media/port";
import { pageMarkSchema } from "@/domains/pilot/page-mark";
import { audienceSchema, PEOPLE_REFUSALS, personSchema } from "@/domains/pilot/people/port";
import { halfStarsSchema } from "@/domains/pilot/reviews/port";
import { editionIdSchema, vintageSchema as yearOrNone, wineIdSchema } from "@/domains/pilot/wines/port";
import { SETUP_REFUSALS } from "@/domains/setup/onboarding-contract";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import { startOf, storyOrder } from "./rules";

/**
 * Story port, lane L15: what has been said and done about one wine over time, and the wines a person watches. The only things
 * stored here are a person's watches and how far each was read. Everything else is read from the tables it belongs to.
 *
 * WHAT IT IS READ FROM, as a request to lane S, with the migration that connects each. Every source is read with the functions of its own
 * lane, so its rules stand in one place. Until `story_tastings` (0244) is there, the tastings and the lessons by a producer's page are missing,
 * and so is what stands below about origins, vintages from a catalog and the dates of a statement after a merge, and under "Cost" the
 * answer of `can_see` for each key and the one walk of `watched`.
 *   The wine page and its vintages (0218, 0244): each is a `wine_statement` with the origin that Wines gives it now. For the page that is its
 *     `page_origin`: its catalog or "Added by a member", and `high` once a moderator checked it. For a vintage it is `member_origin`. `source` is its
 *     `name` and `link` its `url`. Only the page that stands has statements. A vintage that it has from a catalog (`from_entry` of its own
 *     row) has none, also when a merge brought it or a member had typed that year on the page that went: a catalog can list any number of
 *     years, and nobody added them one by one. The page's own statement stands for them, so the story of one vintage can be empty.
 *   Reviews (0234): the rows of `reviews_now(page, null)`, which gives a person one review for each vintage also after a merge. `editedAt` is
 *     `changed_at`, `byProducer` is `works_for`, and `own` is the audience when `member_id` is the reader's.
 *   Posts (0234): those that `post_items` links to the page. `own` is the audience when `post_part` answers `writer`. A page's post has the page
 *     as its source, and no mute is asked for it.
 *   Lessons by Terroir (0218) that name the wine.
 *   Tastings (0244): exactly those that the read `wine_events` of Clubs gives this reader, by the same rule and without calling it, because
 *     one call for each of 200 wines takes too long. `wine_now` has the wine, a pour of it has `shown_at`, the tasting isn't cancelled, and
 *     `can_see` says yes, which alone would let a cancelled one and a covered wine in. One entry for each tasting, however many of its pours are
 *     this wine. When one of them is shown and another covered, the vintages, the arrival and the filter by `editionId` read the shown one
 *     alone, for organisers too, whatever `blind` says. A tasting has no writer: nobody's mute is asked, and `changed_by` is never read.
 *   Lessons by a producer's page (0244): as those by Terroir, with the page as the source, under the name it has now. `can_see` of the lesson
 *     alone decides, the same for everybody: while a moderator hides the page, its own team doesn't see them either, unlike its posts.
 *   Nothing that was published elsewhere comes until there is a source with a licence.
 * Cost. A wine can have thousands of reviews, posts and lessons, and `watched` asks for up to `WATCHES_MAX` stories at once. So no read may ask
 *   `can_see` about all of them. Leave out first, in plain SQL, what is deleted, cancelled, muted or out by its audience, and the tastings of clubs
 *   that the reader can't open, as `wine_events` does. An entry that a moderator hid itself (`is_hidden`) is out for everybody, its writer too:
 *   ask that for each entry. Of the others ask `can_see` once for each key. For one reader and within one read, its answer about one of them
 *   holds for all with the same key. Never remember an answer about a hidden one, or it takes all others of its writer along. The key is who
 *   stands behind it (the writer's member id; for a page the team, never the page; for a tasting the club; for Terroir one fixed value), the
 *   kind, the audience, and whether it is the reader's own.
 *   A page of the story goes by date and stops one entry after it is full. `watched` is one walk over all wines with one such memory, which
 *   ends with the read. In it each wine goes by arrival, the latest first: `readTo` is the first entry that the reader may see, and counting
 *   stops at `NEW_COUNT_MAX` entries that aren't their own. Both look only at what arrived after `seenUntil`, lessons too, because nothing
 *   older changes them.
 *
 * `./rules` holds the decisions as plain functions. What the database must do beyond the types here:
 *
 * What is in a story. One entry per item, also when it names several vintages of the wine or two pages that were merged since.
 *   `inStory` decides, with what `can_see` answers now for this reader. A review or a post goes when its writer closes the profile, and
 *   is closed to others while their account is off, so no entry is by a "Former member", except under a page's name, which doesn't say. First leave
 *   out what the reader may not see, then cut the page and count: no count, mark or cursor may tell that something was left
 *   out. There is no other kind of entry. A bottle's history, a listing, a comment, a message and a tasting note never come here.
 * Dates and arrival. `date` places an entry. `arrivedAt` says when it reached this wine's story, and only that makes it new.
 *     wine_statement  date: when it was said, as exactly as its source says  arrived: when it was added to Terroir
 *     wine_review     date: when it was first written                        arrived: the same
 *     post            date: when it was posted                               arrived: when it named this wine
 *     club_event      date: when it starts                                   arrived: when this wine was first shown there (`shownAt`)
 *     lesson          date: when it was first published                      arrived: when a published version first named this wine
 *   For a wine page or a vintage both are the earliest `added_at` of the page, or of that year, on any page in `wine_ids`.
 *   Match the year with `is not distinct from`, because it is null for a wine made without one. So a merge makes neither new to somebody
 *   who watched one of the two. A vintage that only the other page had is new if it was added after `seenUntil`.
 *   Only what the item shows now is named. A post or a tasting has the earliest of the times that stand beside this wine in it now, over
 *   all vintages and merged pages. So its arrival can be later after a vintage was given, changed or taken off, or the wine was dropped
 *   and named again, and earlier after a merge. A lesson keeps the time of the first version that named the wine under any of its ids,
 *   also when a later one dropped it and another named it again. No other edit and no new version moves an arrival. When a block or a mute
 *   ends, a follow gets its yes or a moderator restores something, the entry is back in its old place with its old arrival, so it is
 *   new only if that is later than `seenUntil`.
 * Merged pages. Ids that are asked for or stored go through `wine_now`, `wine_ids` and `wine_edition_ids` of Wines, so they stand for
 *   the page and the vintage as they are now. Two watches of one person that are for one page now count as one everywhere, with
 *   the marks of `joinWatches`: in both reads, the limit and every command. `wine_now` has no row for a hidden page, so match
 *   watches by `wine_ids`: a watch of a hidden page still counts towards the limit and can be taken back under any of its ids.
 * Watches. A watch holds the member id. Nobody else ever learns of it, and closing the profile deletes it. It shares nothing, so
 *   it needs only a member with a current age answer: consent, suspension and an allowance aren't asked. The limit is
 *   `WATCHES_MAX`, and one person's commands follow each other. `unwatch` and `mark_read` go by the row alone: neither age nor
 *   whether the page is open is asked, and with no row they answer the same for any id, real or not.
 * What was read. A watch starts read up to the moment it is made. `readTo` is the latest `arrivedAt` of all entries that the reader
 *   may see now, for the wine as a whole, or `seenUntil` if that is later. It is not the time of the read: an entry that is being
 *   saved at that moment would then never be new. `mark_read` moves `seenUntil` forward to it, never back and never past now.
 */
export { inStory, isNewEntry, joinWatches, startOf, STORY_TEXT_MAX, storyOrder } from "./rules";
export type { StoryFacts, WatchMarks } from "./rules";

/** Of an entry, an account, a request, a club or a page of a producer. A wine and a vintage have the ids of Wines. */
const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** Always UTC, always microseconds, as in `people/port.ts`: `YYYY-MM-DD"T"HH24:MI:SS.US"Z"`. */
const moment = z.iso.datetime({ precision: 6 });
const count = z.number().int().min(0);

/** The most entries on one page of a story. */
export const STORY_PAGE = 20;
export const WATCHES_MAX = 200;
/** Counting stops here, so that a wine with thousands of new entries costs no more than one with a hundred. A screen says "99+". */
export const NEW_COUNT_MAX = 100;

/* ---------------------------------------------------------------- Entries */

/**
 * As exact as anyone knows, and never filled in: a moment, a day, a month, a year, or null when nobody knows. A screen says
 * "Date unknown" for null. A partial date sorts as text before everything within it, which is what `storyOrder` wants.
 */
export const storyDateSchema = z.union([
  moment, z.iso.date(), z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), z.string().regex(/^\d{4}$/),
]).nullable();
export type StoryDate = z.infer<typeof storyDateSchema>;

/** `non_vintage` is a wine made without a year. When nobody gave or knows the vintage, there is none to name here, as in Wines. */
const vintageSchema = z.strictObject({ editionId: editionIdSchema, vintage: yearOrNone });
const words = z.string().min(1);
/** The start of what was written, or null when there are no words. */
const start = { text: words.nullable(), cut: z.boolean() };
const isStart = ({ text, cut }: { text: string | null; cut: boolean }) => (text === null ? !cut : !startOf(text).cut);

const common = {
  /** The item's own id. With `kind` it is what a report names, except for a statement. */
  id, date: storyDateSchema, arrivedAt: moment, isNew: z.boolean(),
  /**
   * Every vintage of this wine that the item names, each once also after a merge, from old to new and `non_vintage` last.
   * Empty: it is about the wine as a whole, or doesn't say.
   */
  vintages: z.array(vintageSchema),
  /**
   * Who may see it, for an item that is the reader's own. Null for anybody else's. A post that they wrote for a producer's page is their own
   * only while they are on the team that wrote it, as in Feed. After that it can be new to them. Media still gives them their own photo, and
   * Safety still knows them as its writer, so a report of it is refused. A tasting and a lesson are nobody's own: they are new to whoever made
   * them like to anybody, and that person may report them, because both are in `SHARED_KINDS` of Safety.
   */
  own: audienceSchema.nullable(),
};
/**
 * Who says so. `state` tells the sources apart, and a person's has the states of `personSchema`. A producer's page stands under its name alone:
 * nothing here says who wrote for it.
 */
const page = z.strictObject({ state: z.literal("page"), pageId: id, name: words });
const club = z.strictObject({ state: z.literal("club"), clubId: id, name: words });
const terroir = z.strictObject({ state: z.literal("terroir") });
/** No person of Terroir and no page. For a wine page or a vintage it is the origin that Wines gives. `source` is a name to show. */
const outside = z.strictObject({
  state: z.literal("outside"), source: words, link: z.url({ protocol: /^https$/ }).nullable(), confidence: z.enum(["high", "medium", "low"]),
});

/** Every kind but `wine_statement` has the name that Safety gives it, so a screen can offer a report. Every entry has a source of its own kind. */
export const storyEntrySchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("wine_statement"), ...common, own: z.null(), source: outside, ...start, /** On the source's own scale. */ rating: z.number().min(0).nullable() })
    .refine(isStart).refine(({ text, rating }) => text !== null || rating !== null),
  z.strictObject({
    kind: z.literal("wine_review"), ...common, source: personSchema, halfStars: halfStarsSchema, ...start,
    editedAt: moment.nullable(), /** The reviewer works or worked for the producer of this wine. */ byProducer: z.boolean(),
  }).refine(isStart),
  /** `photo` is the first that `item_photos` of Media answers for this reader, or null. */
  z.strictObject({ kind: z.literal("post"), ...common, source: z.union([personSchema, page]), ...start, photo: shownPhotosSchema.element.nullable() }).refine(isStart),
  /** Never the address, the guests or how many there are. `time` has the clock on the wall at the tasting, so a screen shows the right day everywhere. */
  z.strictObject({ kind: z.literal("club_event"), ...common, own: z.null(), date: moment, source: club, title: words, time: eventTimeSchema })
    .refine(({ date, time }) => date === time.startsAt),
  z.strictObject({ kind: z.literal("lesson"), ...common, own: z.null(), source: z.union([terroir, page]), title: words, summary: words }),
]);
export type StoryEntry = z.infer<typeof storyEntrySchema>;
export type StoryKind = StoryEntry["kind"];
export type StorySource = StoryEntry["source"];

/* ---------------------------------------------------------------- Reads: the query of GET /api/pilot/story */

/**
 * `story` is for everyone who has answered about age; a visitor and an account that has not joined get what is open to everyone.
 * With `editionId` it holds only what names that vintage. `only: "new"` holds only what is new, in the same order.
 * `after` is the `next` of the page before. `watched` is for members only.
 */
export const storyQuerySchema = z.discriminatedUnion("view", [
  z.strictObject({ view: z.literal("story"), wineId: wineIdSchema, editionId: editionIdSchema.optional(), only: z.literal("new").optional(), after: pageMarkSchema.optional() }),
  z.strictObject({ view: z.literal("watched") }),
]);
export type StoryQuery = z.infer<typeof storyQuerySchema>;

/** One watch. `newCount` covers every vintage, whichever is shown. Send `readTo` back in `mark_read`. */
const watchSchema = z.strictObject({ since: moment, seenUntil: moment, readTo: moment, newCount: count.max(NEW_COUNT_MAX) })
  .refine(({ seenUntil, readTo, newCount }) => readTo >= seenUntil && (newCount === 0 || readTo > seenUntil));
export type Watch = z.infer<typeof watchSchema>;

export const STORY_VIEWS = {
  /**
   * `wineId` and `editionId` are the ones that stand now, so they can differ from the ones asked for. `watch` is null without
   * a watch. `next` is opaque and holds the place of the last row, so an entry that comes or goes in between makes a page
   * lose or repeat nothing. Only an entry whose own date or arrival was changed meanwhile can.
   */
  story: z.strictObject({ wineId: wineIdSchema, editionId: editionIdSchema.nullable(), watch: watchSchema.nullable(), rows: z.array(storyEntrySchema).max(STORY_PAGE), next: z.string().min(1).max(200).nullable() })
    .refine(({ rows }) => rows.every((row, index) => index === 0 || storyOrder(rows[index - 1], row) < 0))
    .refine(({ watch, rows }) => rows.every((row) => !row.isNew || (watch !== null && row.own === null && row.arrivedAt > watch.seenUntil))),
  /**
   * All of the person's watches at once, the newest first. `wine` is null while a moderator hides the page. Then nothing counts
   * as new: `newCount` is 0 and `readTo` is `seenUntil`. `wineId` may be any id of that page, and `unwatch` takes it off the list.
   */
  watched: z.strictObject({
    rows: z.array(z.strictObject({ wineId: wineIdSchema, wine: z.strictObject({ producer: words, name: words }).nullable(), watch: watchSchema })).max(WATCHES_MAX),
  }),
} as const;
export type StoryView = keyof typeof STORY_VIEWS;
export type StoryRead<V extends StoryView> = z.infer<(typeof STORY_VIEWS)[V]>;
/** A read as the route answers it. `accountId` is the signed-in account it was made for, joined or not, and null for a visitor. */
export const storyViewAnswerSchema = <V extends StoryView>(view: V) =>
  z.strictObject({ version: z.literal(1), accountId: id.nullable(), view: z.literal(view), body: STORY_VIEWS[view] });

/* ---------------------------------------------------------------- Commands: the body of POST /api/pilot/story */

export const storyCommandSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("watch"), wineId: wineIdSchema }),
  z.strictObject({ kind: z.literal("unwatch"), wineId: wineIdSchema }),
  /**
   * The person has seen everything new up to `readTo`, which came from the first page that was read. A screen sends it only once each new
   * entry was on the screen, or when the person says so: a statement about 1998 that was added today stands far down.
   */
  z.strictObject({ kind: z.literal("mark_read"), wineId: wineIdSchema, readTo: moment }),
]);
export type StoryCommand = z.infer<typeof storyCommandSchema>;

/**
 * `accountId` is the account the page shows. It can only stop the command (ACCOUNT_CHANGED), never choose whose it is. The same key
 * with the same command gives the first answer again with `replayed: true`; with another command it is STORY_KEY_CONFLICT.
 * The key of a `mark_read` isn't kept, or every visit would leave a row: sent again, it is `unchanged`.
 */
export const storyRequestSchema = z.strictObject({ version: z.literal(1), accountId: id, operationKey: id, command: storyCommandSchema });
export type StoryRequest = z.infer<typeof storyRequestSchema>;
/** `wineId` is the one that was sent. `unchanged`: it was already so. For `mark_read` also when there is no watch. */
export const storyResultSchema = z.strictObject({
  version: z.literal(1), operationKey: id, replayed: z.boolean(), kind: z.enum(["watch", "unwatch", "mark_read"]), wineId: wineIdSchema, outcome: z.enum(["done", "unchanged"]),
});
export type StoryResult = z.infer<typeof storyResultSchema>;
/** Whether an answer proves that this request was carried out. Any other answer leaves the outcome unknown. */
export function matchesStoryResult({ operationKey, command }: StoryRequest, result: StoryResult): boolean {
  return result.operationKey === operationKey && result.kind === command.kind && result.wineId === command.wineId;
}

/* ---------------------------------------------------------------- Refusals */

/** Every refusal, with the status and the plain message a route answers. The database raises the code. */
export const STORY_REFUSALS = {
  SETUP_AUTH_REQUIRED: SETUP_REFUSALS.SETUP_AUTH_REQUIRED,
  SETUP_ACTOR_DISABLED: { status: 403, message: "This account is turned off, so nothing was changed." },
  [ACCOUNT_CHANGED]: { status: 409, message: "Someone else is signed in on this device now, so nothing was saved." },
  PEOPLE_NOT_JOINED: PEOPLE_REFUSALS.PEOPLE_NOT_JOINED,
  PEOPLE_AGE_NEEDED: PEOPLE_REFUSALS.PEOPLE_AGE_NEEDED,
  STORY_REQUEST_INVALID: { status: 400, message: "Something in this request isn't right. Reload the page and try again." },
  STORY_KEY_CONFLICT: { status: 409, message: "This request was already used for something else. Nothing new was saved." },
  /** One answer for a wine page that is missing or hidden, and for a vintage that isn't this wine's. */
  STORY_NOT_FOUND: { status: 404, message: "We can't find that wine. It may have been removed." },
  STORY_WATCHES_FULL: { status: 409, message: `You can watch up to ${WATCHES_MAX} wines. Stop watching one first.` },
} as const satisfies Record<string, { status: number; message: string }>;
export type StoryRefusalCode = keyof typeof STORY_REFUSALS;
export function isStoryRefusal(code: string): code is StoryRefusalCode {
  return Object.hasOwn(STORY_REFUSALS, code);
}

/* ---------------------------------------------------------------- What the fake and the real adapter both provide */

export type StoryAnswer<T> = { ok: true; value: T } | { ok: false; refusal: StoryRefusalCode };
/** Made for one reader, signed in or a visitor who has passed the age screen: no method takes an actor. A fault that is not a refusal is thrown. */
export interface StoryPort {
  run(request: StoryRequest): Promise<StoryAnswer<StoryResult>>;
  read<Q extends StoryQuery>(query: Q): Promise<StoryAnswer<StoryRead<Q["view"]>>>;
}

/**
 * THE FUNCTIONS OF THE MIGRATION
 * To `authenticated`. The person is read from the verified token. Each first answers SETUP_ACTOR_DISABLED or PEOPLE_NOT_JOINED.
 *   read_wine_story(p_wine_id uuid, p_edition_id uuid, p_only text, p_after text) answers `STORY_VIEWS.story`. Before anything
 *     about the wine it raises PEOPLE_AGE_NEEDED, because `can_see` doesn't ask that for something open to everyone.
 *   read_watched_wines() answers `STORY_VIEWS.watched`. It raises PEOPLE_AGE_NEEDED too: the list shows wines and what others did.
 *   set_wine_watch(p_operation_key uuid, p_kind text, p_wine_id uuid) answers `storyResultSchema`. Only `watch` raises PEOPLE_AGE_NEEDED.
 *   mark_story_read(p_operation_key uuid, p_wine_id uuid, p_read_to text) answers `storyResultSchema`.
 * To `service_role` alone.
 *   public_wine_story(p_wine_id uuid, p_edition_id uuid, p_after text) answers `STORY_VIEWS.story` for a visitor, after Platform's
 *     age check: only what `can_see(null, …)` allows, with `watch` and every `own` null and nothing new.
 */
