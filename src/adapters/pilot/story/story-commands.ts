import type { PeopleResult } from "@/domains/pilot/people/port";
import { isStoryRefusal, matchesStoryResult, storyResultSchema, type StoryCommand, type StoryRequest, type StoryResult } from "@/domains/pilot/story/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { callMember, type MemberRpc } from "@/lib/pilot/member-rpc";

/** The function of each command: migration 0218. */
export const STORY_FUNCTIONS = { watch: "set_wine_watch", unwatch: "set_wine_watch", mark_read: "mark_story_read" } as const satisfies Record<StoryCommand["kind"], string>;

/** Runs commands for one person. `rpc` carries their token, from which the database reads who they are, and `accountId` is its owner. */
export function createStoryCommands({ accountId, rpc }: { accountId: string; rpc: MemberRpc }) {
  return {
    async run(request: StoryRequest): Promise<PeopleResult<StoryResult, string>> {
      if (request.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED };
      const { operationKey, command } = request;
      const args = { p_operation_key: operationKey, ...(command.kind === "mark_read" ? { p_wine_id: command.wineId, p_read_to: command.readTo } : { p_kind: command.kind, p_wine_id: command.wineId }) };
      return callMember(rpc, STORY_FUNCTIONS[command.kind], args, storyResultSchema.refine((result) => matchesStoryResult(request, result)), isStoryRefusal);
    },
  };
}
