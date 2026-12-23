import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { SetupUnavailable } from "@/adapters/pilot/setup/onboarding";
import { sameWine } from "@/domains/pilot/list/answers";
import {
  LIST_PAGE_SIZE, LIST_SEARCH_LIMIT, listChangeResultSchema, wineListSchema, type ListChange, type ListView, type ReplaceTarget,
} from "@/domains/pilot/list/contract";
import type { WineLine } from "@/domains/setup/onboarding-contract";
import { readOnList } from "./catalog";
import { callList, ListRefusal, type ListRpcOptions } from "./rpc";

export type VenueRef = { businessId: string; venueId: string };
/** An answer that names another venue is never passed on. */
export function forVenue<T extends VenueRef>(venue: VenueRef, answer: T): T {
  if (answer.businessId !== venue.businessId || answer.venueId !== venue.venueId) throw new SetupUnavailable(false);
  return answer;
}

export async function readWineList(client: ReceivingDb, venue: VenueRef, page: { view: ListView; search: string; after: string | null }, options?: ListRpcOptions) {
  return forVenue(venue, await callList(client, "pilot_read_wine_list", {
    p_business_id: venue.businessId, p_venue_id: venue.venueId, p_view: page.view, p_search: page.search, p_after: page.after, p_limit: LIST_PAGE_SIZE,
  }, wineListSchema, options));
}

/** What the corrected wine is here today: on the list, removed from it, or neither. Owners only. */
async function readTarget(client: ReceivingDb, venue: VenueRef, wine: WineLine, options?: ListRpcOptions): Promise<ReplaceTarget> {
  const search = `${wine.producer} ${wine.wine}`.slice(0, LIST_SEARCH_LIMIT);
  for (const view of ["listed", "removed"] as const) {
    let after: string | null = null;
    do {
      const page = await readWineList(client, venue, { view, search, after }, options);
      if (!page.canEdit) throw new ListRefusal("SETUP_NOT_OWNER");
      const found = page.wines.find((row) => sameWine(wine, row));
      if (found) return { state: view, approvalId: found.approvalId };
      after = page.nextCursor;
    } while (after !== null);
  }
  return { state: "new" };
}

const sameTarget = (left: ReplaceTarget, right: ReplaceTarget) => left.state === right.state
  && (left.state === "new" || (right.state !== "new" && left.approvalId === right.approvalId));

/**
 * A first look for the plainest message. The database compares the corrected wine with what the person saw again inside
 * the change (0184), and only that counts. Only a wine that is still on the list is checked: when it is not, this same
 * change may already be saved, and the database gives its stored answer or refuses. A corrected wine this list already
 * knows, from any source, is refused.
 */
async function checkReplacement(client: ReceivingDb, change: Extract<ListChange, { action: "replace" }>, options?: ListRpcOptions): Promise<void> {
  const [old] = await readOnList(client, change, "approval_id", [change.approvalId]);
  if (!old) return;
  const target = await readTarget(client, change, change.wine, options);
  if (old.packageKind !== "bottle") throw new ListRefusal("LIST_BOTTLE_ONLY");
  if (sameWine(change.wine, old)) throw new ListRefusal("LIST_SAME_WINE");
  if (!sameTarget(change.target, target)) {
    // The change itself moves its target; only a wine that is still listed now proves that it was not saved meanwhile.
    if ((await readOnList(client, change, "approval_id", [change.approvalId])).length > 0) throw new ListRefusal("LIST_TARGET_CHANGED");
  } else if (change.target.state !== "new") throw new ListRefusal("LIST_TARGET_EXISTS");
}

const FUNCTIONS = { remove: "pilot_list_remove", put_back: "pilot_list_put_back", replace: "pilot_list_replace" } as const;

export async function changeWineList(client: ReceivingDb, change: ListChange, options?: ListRpcOptions) {
  if (change.action === "replace") await checkReplacement(client, change, options);
  return forVenue(change, await callList(client, FUNCTIONS[change.action], {
    p_request_key: change.requestKey, p_business_id: change.businessId, p_venue_id: change.venueId, p_approval_id: change.approvalId,
    ...(change.action === "replace" ? { p_wine: change.wine, p_target: change.target } : {}),
  }, listChangeResultSchema, options));
}
