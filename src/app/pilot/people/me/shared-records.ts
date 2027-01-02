import { INBOX_VIEWS } from "@/domains/pilot/inbox/port";
import { marketViewAnswerSchema, type MarketRead } from "@/domains/pilot/market/port";
import type { Sent } from "../../setup/setup-api";
import { readLane } from "../people-api";

const INBOX = "/api/pilot/inbox", MARKET = "/api/pilot/market";
/** One page of a list, with the account that it is about. */
export type Page<R> = { accountId: string; rows: R[]; next: string | null };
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
