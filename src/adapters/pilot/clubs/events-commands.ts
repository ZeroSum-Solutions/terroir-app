import { eventsResultSchema, isEventsRefusal, matchesEventsResult, type EventsRequest, type EventsResult } from "@/domains/pilot/clubs/port";
import type { PeopleResult } from "@/domains/pilot/people/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { callMember, type MemberRpc } from "@/lib/pilot/member-rpc";

/** The one function for every command about a tasting, its seats, its wines and the notes about them. `clubs/events.ts` says what it does. */
export const WRITE_EVENT = "write_club_event";

/** Runs commands for one person. `rpc` carries their token, from which the database reads who they are, and `accountId` is its owner. */
export function createEventsCommands({ accountId, rpc }: { accountId: string; rpc: MemberRpc }) {
  return {
    async run(request: EventsRequest): Promise<PeopleResult<EventsResult, string>> {
      if (request.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED };
      return callMember(rpc, WRITE_EVENT, { p_operation_key: request.operationKey, p_command: request.command },
        eventsResultSchema.refine((result) => matchesEventsResult(request, result)), isEventsRefusal);
    },
  };
}
