import { callPeople, type PeopleRpc } from "@/adapters/pilot/people/people-rpc";
import type { PeopleResult } from "@/domains/pilot/people/port";
import { matchesSafetyResult, safetyResultSchema, type SafetyCommand, type SafetyRequest, type SafetyResult } from "@/domains/pilot/safety/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

/** The command's database function, and what it takes beside the operation key. */
function callFor(command: SafetyCommand): [name: string, args: Record<string, unknown>] {
  if ("memberId" in command) return ["set_member_contact", { p_kind: command.kind, p_member_id: command.memberId }];
  const { item, note } = command;
  if (command.kind === "report") return ["report_content", { p_kind: item.kind, p_item: item.id, p_reason: command.reason, p_note: note }];
  const { decision, seen } = command;
  return ["decide_case", {
    p_kind: item.kind, p_item: item.id, p_action: decision.action, p_rule: "rule" in decision ? decision.rule : null, p_days: "days" in decision ? decision.days : null,
    p_note: note, p_seen_reports: seen.reports, p_seen_decisions: seen.decisions, p_seen_suspensions: seen.suspensions,
  }];
}

/** Runs commands for one person. `rpc` carries their token, from which the database reads who they are, and `accountId` is its owner. */
export function createContact({ accountId, rpc }: { accountId: string; rpc: PeopleRpc }) {
  return {
    async run(request: SafetyRequest): Promise<PeopleResult<SafetyResult, string>> {
      if (request.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED };
      const [name, args] = callFor(request.command);
      return callPeople(rpc, name, { p_operation_key: request.operationKey, ...args }, safetyResultSchema.refine((result) => matchesSafetyResult(request, result)));
    },
  };
}
