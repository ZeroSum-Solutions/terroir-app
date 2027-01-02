import { PEOPLE_REFUSALS, type FollowList, type MemberRecords } from "@/domains/pilot/people/port";
import type { Sent } from "../../setup/setup-api";
import type { Refused } from "../form-parts";
import { readFollows, readRecords, type FollowView } from "../people-api";
import { askEnquiries, askFeed, askListing, askListings, askMessages, askNotes, askReviews, feedOf, listingOf, reviewsOf, type Page } from "./shared-records";

/** The requests first: one that is answered meanwhile is then in two lists, and otherwise it would be in none. */
const LISTS = ["requests", "followers", "following"] as const satisfies readonly FollowView[];
/** For an answer about another account than this page's: someone else signed in meanwhile. */
const SOMEONE_ELSE: Refused = { code: "SETUP_AUTH_REQUIRED", message: PEOPLE_REFUSALS.SETUP_AUTH_REQUIRED.message };

/** Stops the whole copy. */
class Stopped extends Error {
  constructor(readonly refused: Refused) { super(refused.code); }
}
/** An answer about this account. Any other answer, or none, stops the copy. */
function mine<T extends { accountId: string | null }>(accountId: string, sent: Sent<T>): T {
  if (!sent.ok) throw new Stopped(sent);
  if (sent.data.accountId !== accountId) throw new Stopped(SOMEONE_ELSE);
  return sent.data;
}
/** A list to its last page. */
async function all<R>(accountId: string, ask: (after: string | null) => Promise<Sent<Page<R>>>): Promise<R[]> {
  let rows: R[] = [], after: string | null = null;
  do {
    const page: Page<R> = mine(accountId, await ask(after));
    // It would go on for ever.
    if (page.next !== null && page.next === after) throw new Stopped({ code: "NO_ANSWER", message: "" });
    rows = [...rows, ...page.rows];
    after = page.next;
  } while (after !== null);
  return rows;
}
const askFollows = (view: FollowView, signal: AbortSignal) => async (after: string | null): Promise<Sent<Page<FollowList["people"][number]>>> => {
  const sent = await readFollows(view, after, signal);
  return sent.ok ? { ok: true, data: { accountId: sent.data.accountId, rows: sent.data.people, next: sent.data.nextCursor } } : sent;
};

/** Their lists of people, and what they wrote, listed and asked for: only someone with a profile can read these. */
async function readLists(accountId: string, signal: AbortSignal) {
  let people: Partial<Record<FollowView, FollowList["people"]>> = {}, listings: ReturnType<typeof listingOf>[] = [];
  for (const view of LISTS) people = { ...people, [view]: await all(accountId, askFollows(view, signal)) };
  for (const row of await all(accountId, (after) => askListings(after, signal))) {
    listings = [...listings, listingOf(row, row.own.hidden ? null : mine(accountId, await askListing(row.listingId, signal)).body)];
  }
  return {
    ...people, listings, enquiries: await all(accountId, (after) => askEnquiries(after, signal)),
    ...feedOf(await all(accountId, (after) => askFeed(after, signal))), ...reviewsOf(await all(accountId, (after) => askReviews(after, signal))),
    tastingNotes: await all(accountId, (after) => askNotes(after, signal)),
  };
}

/**
 * What this lane holds about the reader, with what they wrote and listed in the other lanes, as one JSON file. All of it or
 * nothing, because a file that misses a part would look whole.
 */
export async function readMyData(accountId: string, signal: AbortSignal): Promise<{ ok: true; name: string; text: string } | { ok: false; refused: Refused }> {
  try {
    const sent = await readRecords(signal);
    const { records } = mine(accountId, sent.ok ? { ok: true, data: { accountId: sent.data.membership.accountId, records: sent.data } } : sent);
    const lists = records.membership.state === "joined" ? await readLists(accountId, signal) : {};
    const messages = await all(accountId, (after) => askMessages(after, signal));
    return { ok: true, name: `terroir-my-data-${records.readAt.slice(0, 10)}.json`, text: fileOf(records, { ...lists, messages }) };
  } catch (error) {
    if (error instanceof Stopped) return { ok: false, refused: error.refused };
    throw error;
  }
}

/** Without the port's `version` and `view`, which say how an answer was sent and nothing about the person. */
function fileOf({ readAt, membership, closedProfiles, ageConfirmations, consents }: MemberRecords, more: object): string {
  const standing = membership.state === "joined"
    ? { joined: true, workspaceId: membership.tenantId, profile: membership.profile, ageConfirmed: membership.ageConfirmed, agreement: membership.consent } : { joined: false };
  return `${JSON.stringify({
    madeAt: readAt, accountId: membership.accountId, accountMadeByJoining: membership.marked, ...standing, closedProfiles, ageConfirmations, consents, ...more,
  }, null, 2)}\n`;
}
