import { feedReceiptSchema, isFeedRefusal, matchesFeedReceipt, type FeedCommand, type FeedReceipt, type FeedRequest } from "@/domains/pilot/feed/port";
import type { PeopleResult } from "@/domains/pilot/people/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { callMember, type MemberRpc } from "@/lib/pilot/member-rpc";

/** The commands that have a database function, and its name. `create_post` itself refuses with SAFETY_NOT_OPEN what its migration doesn't bring yet, such as photos for a page. */
export const FUNCTIONS = {
  create_post: "create_post", delete_post: "delete_post", change_audience: "change_audience", add_comment: "add_comment", delete_comment: "delete_comment",
  follow: "follow_page", unfollow: "unfollow_page",
} as const;
type Connected = Extract<FeedCommand, { kind: keyof typeof FUNCTIONS }>;
export type ConnectedRequest = FeedRequest & { command: Connected };
export const isConnected = (request: FeedRequest): request is ConnectedRequest => Object.hasOwn(FUNCTIONS, request.command.kind);

/** Runs commands for one person. `rpc` carries their token, from which the database reads who they are, and `accountId` is its owner. */
export function createFeedCommands({ accountId, rpc }: { accountId: string; rpc: MemberRpc }) {
  return {
    async run(request: ConnectedRequest): Promise<PeopleResult<FeedReceipt, string>> {
      if (request.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED };
      const { operationKey, command } = request;
      return callMember(rpc, FUNCTIONS[command.kind], { p_operation_key: operationKey, p_command: command },
        feedReceiptSchema.refine((receipt) => matchesFeedReceipt(request, receipt)), isFeedRefusal);
    },
  };
}
