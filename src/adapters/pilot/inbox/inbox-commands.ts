import { inboxResultSchema, isInboxRefusal, matchesInboxResult, type InboxCommand, type InboxRequest, type InboxResult } from "@/domains/pilot/inbox/port";
import type { PeopleResult } from "@/domains/pilot/people/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { callMember, type MemberRpc } from "@/lib/pilot/member-rpc";

/** The commands that have a database function: migration 0216. Notices come later. */
const FUNCTIONS = {
  send: "send_message", accept: "accept_chat", leave: "leave_chat", delete: "delete_message", seen: "mark_chat_seen",
} as const;
type Connected = Extract<InboxCommand, { kind: keyof typeof FUNCTIONS }>;
export type ConnectedRequest = InboxRequest & { command: Connected };
export const isConnected = (request: InboxRequest): request is ConnectedRequest => Object.hasOwn(FUNCTIONS, request.command.kind);
export const functionFor = ({ command }: ConnectedRequest): string => FUNCTIONS[command.kind];

/** Runs commands for one person. `rpc` carries their token, from which the database reads who they are, and `accountId` is its owner. */
export function createInboxCommands({ accountId, rpc }: { accountId: string; rpc: MemberRpc }) {
  return {
    async run(request: ConnectedRequest): Promise<PeopleResult<InboxResult, string>> {
      if (request.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED };
      return callMember(rpc, functionFor(request), { p_operation_key: request.operationKey, p_command: request.command },
        inboxResultSchema.refine((result) => matchesInboxResult(request, result)), isInboxRefusal);
    },
  };
}
