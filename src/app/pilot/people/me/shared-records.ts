import { eventsViewAnswerSchema } from "@/domains/pilot/clubs/port";
import { feedViewAnswerSchema, type FeedRead } from "@/domains/pilot/feed/port";
import { INBOX_VIEWS } from "@/domains/pilot/inbox/port";
import { marketViewAnswerSchema, type MarketRead } from "@/domains/pilot/market/port";
import { reviewsViewAnswerSchema, type ReviewsRecord } from "@/domains/pilot/reviews/port";
import type { Sent } from "../../setup/setup-api";
import { readLane } from "../people-api";

const INBOX = "/api/pilot/inbox", MARKET = "/api/pilot/market", FEED = "/api/pilot/feed", REVIEWS = "/api/pilot/reviews", EVENTS = "/api/pilot/clubs/events";
/** One page of a list, with the account that it is about: null for nobody's. */
export type Page<R> = { accountId: string | null; rows: R[]; next: string | null };
type Ask<R> = (after: string | null, signal: AbortSignal) => Promise<Sent<Page<R>>>;
const from = (after: string | null): Record<string, string> => (after === null ? {} : { after });
const pageOf = <T, R>(sent: Sent<T>, take: (answer: T) => Page<R>): Sent<Page<R>> => (sent.ok ? { ok: true, data: take(sent.data) } : sent);

/** Every message they wrote and didn't delete, also from profiles they closed. It doesn't say who it went to. */
export const askMessages = (async (after, signal) =>
  pageOf(await readLane(INBOX, { view: "records", ...from(after) }, INBOX_VIEWS.records, signal), ({ accountId, messages, next }) => ({ accountId, rows: messages, next }))) satisfies Ask<unknown>;

type Mine = MarketRead<"mine">["rows"][number];
export const askListings: Ask<Mine> = async (after, signal) =>
  pageOf(await readLane(MARKET, { view: "mine", ...from(after) }, marketViewAnswerSchema("mine"), signal), ({ accountId, body }) => ({ accountId, ...body }));

type Whole = MarketRead<"listing">;
/** The list leaves out what the seller wrote, so each listing is asked for that. */
export const askListing = (id: string, signal: AbortSignal) => readLane(MARKET, { view: "listing", id }, marketViewAnswerSchema("listing"), signal);
/**
 * One listing as the file holds it. `whole` is null for one that a moderator hid: that opens for nobody, its seller either.
 * `leftOut` names each part that there may be and that nobody could read, or an empty one would look like the whole truth.
 */
export const listingOf = ({ listingId, own, wine, sizeMl, price, state, bottleGone, listedAt, expiresAt }: Mine, whole: Whole | null) => ({
  listingId, bottleId: own.bottleId, wine, sizeMl, price, state, outcome: own.outcome, bottleGone, listedAt, expiresAt,
  hiddenByModerator: own.hidden, note: whole?.note ?? null, history: whole?.history ?? [], leftOut: [...(wine ? [] : ["wine"]), ...(whole ? [] : ["note", "history"])],
});

/** What they asked other sellers. Market shows the latest offer alone. The seller's name isn't in it: the file is about the reader. */
export const askEnquiries = (async (after, signal) =>
  pageOf(await readLane(MARKET, { view: "enquiries", side: "buying", ...from(after) }, marketViewAnswerSchema("enquiries"), signal), ({ accountId, body }) => ({
    accountId, next: body.next,
    rows: body.rows.map(({ enquiryId, listingId, listing, askedAt, words, hidden, offer }) => ({
      enquiryId, listingId, wine: listing?.wine ?? null, askedAt, words, hiddenByModerator: hidden, latestOffer: offer, leftOut: [...(listing?.wine ? [] : ["wine"]), ...(hidden ? ["words"] : [])],
    })),
  }))) satisfies Ask<unknown>;

/** The rows of one kind. */
const only = <R extends { kind: string }, K extends R["kind"]>(rows: R[], kind: K) => rows.filter((row): row is Extract<R, { kind: K }> => row.kind === kind);

type FeedRecord = FeedRead<"records">["rows"][number];
export const askFeed: Ask<FeedRecord> = async (after, signal) =>
  pageOf(await readLane(FEED, { view: "records", ...from(after) }, feedViewAnswerSchema("records"), signal), ({ accountId, body }) => ({ accountId, ...body }));
/** Every post and comment they didn't delete, and what they like and follow. Feed gives the ids of wines, posts and photos, and no names. */
export const feedOf = (rows: FeedRecord[]) => ({
  posts: only(rows, "post").map(({ postId, asPage, audience, text, photos, wines, at, changedAt, hidden }) => (
    { postId, forProducerPage: asPage, audience, text, photos, wines, postedAt: at, changedAt, hiddenByModerator: hidden })),
  comments: only(rows, "comment").map(({ commentId, postId, replyTo, text, at, hidden }) => ({ commentId, postId, replyTo, text, writtenAt: at, hiddenByModerator: hidden })),
  likes: only(rows, "like").map(({ item, at }) => ({ ...item, likedAt: at })),
  followedPages: only(rows, "follow").map(({ target, at }) => ({ ...target, since: at })),
});

export const askReviews: Ask<ReviewsRecord> = async (after, signal) =>
  pageOf(await readLane(REVIEWS, { view: "records", ...from(after) }, reviewsViewAnswerSchema("records"), signal), ({ accountId, body }) => ({ accountId, ...body }));
/** Every review with what it said before, and every price. An earlier version can be on the page after its review, so this needs all the rows. */
export const reviewsOf = (rows: ReviewsRecord[]) => ({
  reviews: only(rows, "review").map(({ reviewId, wineId, editionId, wine, halfStars, text, audience, writtenAt, changedAt, hidden, current }) => ({
    reviewId, wineId, editionId, wine, stars: halfStars / 2, text, audience, writtenAt, changedAt, hiddenByModerator: hidden,
    /** Two pages of one wine were joined, and they had written about both. */ replacedByLaterReview: !current,
    earlierVersions: only(rows, "earlier_version").filter((version) => version.reviewId === reviewId).map((version) => ({ stars: version.halfStars / 2, text: version.text, writtenAt: version.at })),
    leftOut: wine ? [] : ["wine"],
  })),
  prices: only(rows, "price").map(({ priceId, wineId, editionId, wine, price, shop, seenOn, addedAt, hidden }) => (
    { priceId, wineId, editionId, wine, price, shop, seenOn, addedAt, hiddenByModerator: hidden, leftOut: wine ? [] : ["wine"] })),
});

/** What they noted at a club's tastings, also under a profile they closed. A wine that is still covered isn't named to them either. */
export const askNotes = (async (after, signal) =>
  pageOf(await readLane(EVENTS, { view: "my_notes", ...from(after) }, eventsViewAnswerSchema("my_notes"), signal), ({ accountId, body }) => ({
    accountId, next: body.next,
    rows: body.rows.map(({ noteId, eventId, pourId, title, time, wine, halfStars, words, writtenAt }) => ({
      noteId, eventId, pourId, tasting: title, time, wine, stars: halfStars === null ? null : halfStars / 2, words, writtenAt, leftOut: [...(title === null ? ["tasting"] : []), ...(wine ? [] : ["wine"])],
    })),
  }))) satisfies Ask<unknown>;
