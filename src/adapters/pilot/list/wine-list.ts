import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { LIST_PAGE_SIZE, listChangeResultSchema, wineListSchema, type ListChange, type ListView } from "@/domains/pilot/list/contract";
import { callList, type ListRpcOptions } from "./rpc";

export type VenueRef = { businessId: string; venueId: string };

export function readWineList(client: ReceivingDb, venue: VenueRef, page: { view: ListView; search: string; after: string | null }, options?: ListRpcOptions) {
  return callList(client, "pilot_read_wine_list", {
    p_business_id: venue.businessId, p_venue_id: venue.venueId, p_view: page.view, p_search: page.search, p_after: page.after, p_limit: LIST_PAGE_SIZE,
  }, wineListSchema, options);
}

const FUNCTIONS = { remove: "pilot_list_remove", put_back: "pilot_list_put_back", replace: "pilot_list_replace" } as const;

export function changeWineList(client: ReceivingDb, change: ListChange, options?: ListRpcOptions) {
  return callList(client, FUNCTIONS[change.action], {
    p_request_key: change.requestKey, p_business_id: change.businessId, p_venue_id: change.venueId, p_approval_id: change.approvalId,
    ...(change.action === "replace" ? { p_wine: change.wine } : {}),
  }, listChangeResultSchema, options);
}
