import { callPeople, type PeopleRpc } from "@/adapters/pilot/people/people-rpc";
import type { PeopleResult } from "@/domains/pilot/people/port";
import { matchesSafetyResult, safetyResultSchema, type SafetyCommand, type SafetyRequest, type SafetyResult } from "@/domains/pilot/safety/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

/** The commands that work now. A decision waits for the desk's reads: a moderator can't decide a case that nobody can open. */
export type ConnectedCommand = Exclude<SafetyCommand, { kind: "decide" }>;
type ConnectedRequest = SafetyRequest & { command: ConnectedCommand };
export const isConnected = (request: SafetyRequest): request is ConnectedRequest => request.command.kind !== "decide";

/** The command's database function, and what it takes beside the operation key. */
function callFor(command: ConnectedCommand): [name: string, args: Record<string, unknown>] {
  if (command.kind !== "report") return ["set_member_contact", { p_kind: command.kind, p_member_id: command.memberId }];
  const { item, reason, note } = command;
  return ["report_content", { p_kind: item.kind, p_item: item.id, p_reason: reason, p_note: note }];
}

/** Runs commands for one person. `rpc` carries their token, from which the database reads who they are, and `accountId` is its owner. */
export function createContact({ accountId, rpc }: { accountId: string; rpc: PeopleRpc }) {
  return {
    async run(request: ConnectedRequest): Promise<PeopleResult<SafetyResult, string>> {
      if (request.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED };
      const [name, args] = callFor(request.command);
      return callPeople(rpc, name, { p_operation_key: request.operationKey, ...args }, safetyResultSchema.refine((result) => matchesSafetyResult(request, result)));
    },
  };
}
