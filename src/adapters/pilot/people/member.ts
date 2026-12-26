import type { z } from "zod";

import { memberAnswerSchema, type MemberAnswer, type MemberCommand, type PeopleResult } from "@/domains/pilot/people/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { callPeople, type PeopleRpc } from "./people-rpc";

type JoinCommand = Extract<MemberCommand, { kind: "join" }>;
type JoinAnswer = Extract<MemberAnswer, { kind: "join" }>;
/** The port lists `join` first; the type here fails to compile if that ever changes. */
const joinAnswer: z.ZodType<JoinAnswer> = memberAnswerSchema.options[0];

/** What a join form holds, whether the person was signed in when they sent it or not. */
export type JoinDetails = Pick<JoinCommand, "handle" | "displayName" | "age" | "consent">;

export const joinWith = (rpc: PeopleRpc, operationKey: string, { handle, displayName, age, consent }: JoinDetails): Promise<PeopleResult<JoinAnswer, string>> =>
  callPeople(rpc, "join_terroir", {
    p_operation_key: operationKey, p_handle: handle, p_display_name: displayName,
    p_old_enough: age.oldEnough, p_age_version: age.ruleVersion, p_country: age.country,
    p_agreed: consent.agreed, p_consent_version: consent.version,
  }, joinAnswer);

/** What `PeoplePort` can do since 0199 for one signed-in person. `rpc` calls as them: the database reads who that is from the token. */
export function createMember({ accountId, rpc }: { accountId: string; rpc: PeopleRpc }) {
  return {
    async join(command: JoinCommand): Promise<PeopleResult<JoinAnswer, string>> {
      return command.accountId === accountId ? joinWith(rpc, command.operationKey, command) : { ok: false, code: ACCOUNT_CHANGED };
    },
  };
}
