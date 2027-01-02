import { isLearnRefusal, learnResultSchema, matchesLearnResult, type LearnCommand, type LearnRequest, type LearnResult } from "@/domains/pilot/learn/port";
import type { PeopleResult } from "@/domains/pilot/people/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { callMember, type MemberRpc } from "@/lib/pilot/member-rpc";

/** The function of each command: migration 0217. `write_lesson` itself refuses a lesson by a producer's page until 0243. */
export const LEARN_FUNCTIONS = {
  finish: "save_lesson_progress", unfinish: "save_lesson_progress", publish: "write_lesson", revise: "write_lesson", remove: "write_lesson",
} as const satisfies Record<LearnCommand["kind"], string>;

/** Runs commands for one person. `rpc` carries their token, from which the database reads who they are, and `accountId` is its owner. */
export function createLearnCommands({ accountId, rpc }: { accountId: string; rpc: MemberRpc }) {
  return {
    async run(request: LearnRequest): Promise<PeopleResult<LearnResult, string>> {
      if (request.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED };
      const { operationKey, command } = request;
      return callMember(rpc, LEARN_FUNCTIONS[command.kind], { p_operation_key: operationKey, p_command: command },
        learnResultSchema.refine((result) => matchesLearnResult(request, result)), isLearnRefusal);
    },
  };
}
