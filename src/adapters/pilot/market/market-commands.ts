import { isMarketRefusal, marketResultSchema, matchesMarketResult, type MarketCommand, type MarketRequest, type MarketResult } from "@/domains/pilot/market/port";
import type { PeopleResult } from "@/domains/pilot/people/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { callMember, type MemberRpc } from "@/lib/pilot/member-rpc";

/** The function of each command: migration 0219. `save_listing` itself refuses shared history, which comes later. */
export const MARKET_FUNCTIONS = {
  create_listing: "save_listing", change_listing: "save_listing", end_listing: "end_listing", reopen_listing: "end_listing",
  enquire: "send_enquiry", answer_enquiry: "answer_enquiry",
  make_offer: "make_offer", withdraw_offer: "settle_offer", accept_offer: "settle_offer", decline_offer: "settle_offer",
} as const satisfies Record<MarketCommand["kind"], string>;

/** Runs commands for one person. `rpc` carries their token, from which the database reads who they are, and `accountId` is its owner. */
export function createMarketCommands({ accountId, rpc }: { accountId: string; rpc: MemberRpc }) {
  return {
    async run(request: MarketRequest): Promise<PeopleResult<MarketResult, string>> {
      if (request.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED };
      const { operationKey, command } = request;
      return callMember(rpc, MARKET_FUNCTIONS[command.kind], { p_operation_key: operationKey, p_command: command },
        marketResultSchema.refine((result) => matchesMarketResult(request, result)), isMarketRefusal);
    },
  };
}
