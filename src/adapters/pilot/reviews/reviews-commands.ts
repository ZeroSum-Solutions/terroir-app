import type { PeopleResult } from "@/domains/pilot/people/port";
import { isReviewsRefusal, matchesReviewsResult, reviewsResultSchema, type ReviewsCommand, type ReviewsRequest, type ReviewsResult } from "@/domains/pilot/reviews/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { callMember, type MemberRpc } from "@/lib/pilot/member-rpc";

/** The function of each command: migration 0222. */
export const REVIEWS_FUNCTIONS = {
  write_review: "write_wine_review", delete_review: "write_wine_review", add_price: "write_wine_price", delete_price: "write_wine_price",
} as const satisfies Record<ReviewsCommand["kind"], string>;

/** Runs commands for one person. `rpc` carries their token, from which the database reads who they are, and `accountId` is its owner. */
export function createReviewsCommands({ accountId, rpc }: { accountId: string; rpc: MemberRpc }) {
  return {
    async run(request: ReviewsRequest): Promise<PeopleResult<ReviewsResult, string>> {
      if (request.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED };
      const { operationKey, command } = request;
      return callMember(rpc, REVIEWS_FUNCTIONS[command.kind], { p_operation_key: operationKey, p_command: command },
        reviewsResultSchema.refine((result) => matchesReviewsResult(request, result)), isReviewsRefusal);
    },
  };
}
