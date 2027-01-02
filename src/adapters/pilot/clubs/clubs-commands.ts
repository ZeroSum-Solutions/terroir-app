import { clubsResultSchema, isClubsRefusal, matchesClubsResult, type ClubsRequest, type ClubsResult } from "@/domains/pilot/clubs/port";
import type { PeopleResult } from "@/domains/pilot/people/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { callMember, type MemberRpc } from "@/lib/pilot/member-rpc";

/** The one function for every command about a club and who is in it. `clubs/port.ts` says what it does. */
export const WRITE_CLUB = "write_club";

/** Runs commands for one person. `rpc` carries their token, from which the database reads who they are, and `accountId` is its owner. */
export function createClubsCommands({ accountId, rpc }: { accountId: string; rpc: MemberRpc }) {
  return {
    async run(request: ClubsRequest): Promise<PeopleResult<ClubsResult, string>> {
      if (request.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED };
      return callMember(rpc, WRITE_CLUB, { p_operation_key: request.operationKey, p_command: request.command },
        clubsResultSchema.refine((result) => matchesClubsResult(request, result)), isClubsRefusal);
    },
  };
}
