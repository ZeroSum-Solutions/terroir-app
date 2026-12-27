import { memberAnswerSchema, type MemberAnswer, type MemberCommand, type PeopleResult } from "@/domains/pilot/people/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { callMember, type MemberRpc } from "@/lib/pilot/member-rpc";

/** The commands that work now. Deleting an account checks a password and takes more than one step, so it is not one call like these. */
export type Connected = Exclude<MemberCommand, { kind: "delete_account" }>;
export const isConnected = (command: MemberCommand): command is Connected => command.kind !== "delete_account";

/** The command's database function, and what it takes beside the operation key. */
function callFor(command: Connected): [name: string, args: Record<string, unknown>] {
  switch (command.kind) {
    case "join": {
      const { handle, displayName, age, consent } = command;
      return ["join_terroir", {
        p_handle: handle, p_display_name: displayName, p_old_enough: age.oldEnough, p_age_version: age.ruleVersion, p_country: age.country,
        p_agreed: consent.agreed, p_consent_version: consent.version,
      }];
    }
    case "confirm_age": return ["confirm_member_age", { p_old_enough: command.age.oldEnough, p_age_version: command.age.ruleVersion, p_country: command.age.country }];
    case "save_profile": return ["save_member_profile", { p_expected_version: command.expectedVersion, p_display_name: command.displayName, p_audience: command.audience }];
    case "set_consent": return ["set_member_consent", { p_agreed: command.consent.agreed, p_consent_version: command.consent.version }];
    case "follow": return ["follow_member", { p_member_id: command.memberId }];
    case "unfollow": return ["unfollow_member", { p_member_id: command.memberId }];
    case "answer_follow": return ["answer_follow", { p_member_id: command.memberId, p_accept: command.accept }];
    case "remove_follower": return ["remove_follower", { p_member_id: command.memberId }];
  }
}

/** Runs commands for one person. `rpc` carries their token, from which the database reads who they are, and `accountId` is its owner. */
export function createMember({ accountId, rpc }: { accountId: string; rpc: MemberRpc }) {
  return {
    async run(command: Connected): Promise<PeopleResult<MemberAnswer, string>> {
      if (command.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED };
      const [name, args] = callFor(command);
      return callMember(rpc, name, { p_operation_key: command.operationKey, ...args }, memberAnswerSchema.refine(({ kind }) => kind === command.kind));
    },
  };
}
