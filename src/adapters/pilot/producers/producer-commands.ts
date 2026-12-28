import type { PeopleResult } from "@/domains/pilot/people/port";
import { isProducerRefusal, matchesProducerResult, producerResultSchema, type ProducerRequest, type ProducerResult } from "@/domains/pilot/producers/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { callMember, type MemberRpc } from "@/lib/pilot/member-rpc";

/** The one function for all twelve commands: migration 0220. It refuses a page's photos itself, which come later. */
export const WRITE_PRODUCER = "write_producer";

/** Runs commands for one person. `rpc` carries their token, from which the database reads who they are, and `accountId` is its owner. */
export function createProducerCommands({ accountId, rpc }: { accountId: string; rpc: MemberRpc }) {
  return {
    async run(request: ProducerRequest): Promise<PeopleResult<ProducerResult, string>> {
      if (request.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED };
      return callMember(rpc, WRITE_PRODUCER, { p_operation_key: request.operationKey, p_command: request.command },
        producerResultSchema.refine((result) => matchesProducerResult(request, result)), isProducerRefusal);
    },
  };
}
