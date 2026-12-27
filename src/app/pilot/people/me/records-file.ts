import { PEOPLE_REFUSALS, type FollowList, type MemberRecords } from "@/domains/pilot/people/port";
import type { Refused } from "../form-parts";
import { readFollows, readRecords, type FollowView } from "../people-api";

/** The requests first: one that is answered meanwhile is then in two lists, and otherwise it would be in none. */
const LISTS = ["requests", "followers", "following"] as const satisfies readonly FollowView[];
type Lists = Partial<Record<FollowView, FollowList["people"]>>;
/** For an answer about another account than this page's: someone else signed in meanwhile. */
const SOMEONE_ELSE: Refused = { code: "SETUP_AUTH_REQUIRED", message: PEOPLE_REFUSALS.SETUP_AUTH_REQUIRED.message };

/**
 * Everything this lane holds about the reader, as one JSON file: their records, and each of their lists to the last page. All of
 * it or nothing, because a file that misses a part would look whole. An account without a profile has no lists.
 */
export async function readMyData(accountId: string, signal: AbortSignal): Promise<{ ok: true; name: string; text: string } | { ok: false; refused: Refused }> {
  const records = await readRecords(signal);
  if (!records.ok) return { ok: false, refused: records };
  if (records.data.membership.accountId !== accountId) return { ok: false, refused: SOMEONE_ELSE };
  let lists: Lists = {};
  for (const view of records.data.membership.state === "joined" ? LISTS : []) {
    let people: FollowList["people"] = [], next: string | null = null;
    do {
      const page = await readFollows(view, next, signal);
      if (!page.ok) return { ok: false, refused: page };
      if (page.data.accountId !== accountId) return { ok: false, refused: SOMEONE_ELSE };
      people = [...people, ...page.data.people];
      next = page.data.nextCursor;
    } while (next !== null);
    lists = { ...lists, [view]: people };
  }
  return { ok: true, name: `terroir-my-data-${records.data.readAt.slice(0, 10)}.json`, text: fileOf(records.data, lists) };
}

/** Without the port's `version` and `view`, which say how an answer was sent and nothing about the person. */
function fileOf({ readAt, membership, closedProfiles, ageConfirmations, consents }: MemberRecords, lists: Lists): string {
  const standing = membership.state === "joined"
    ? { joined: true, workspaceId: membership.tenantId, profile: membership.profile, ageConfirmed: membership.ageConfirmed, agreement: membership.consent } : { joined: false };
  return `${JSON.stringify({
    madeAt: readAt, accountId: membership.accountId, accountMadeByJoining: membership.marked, ...standing, closedProfiles, ageConfirmations, consents, ...lists,
  }, null, 2)}\n`;
}
