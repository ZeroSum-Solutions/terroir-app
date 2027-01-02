import type { PeopleResult } from "@/domains/pilot/people/port";
import { isWinesRefusal, matchesWinesResult, winesResultSchema, type WinesCommand, type WinesRequest, type WinesResult } from "@/domains/pilot/wines/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { callMember, type MemberRpc } from "@/lib/pilot/member-rpc";

/** The database function of each command: migrations 0208, 0209, 0223 and 0239. Of the catalogs, only X-Wines is there to add a wine from. */
const FUNCTIONS = {
  add_wine: "add_wine_page", add_vintage: "add_wine_vintage", link: "link_own_wine", unlink: "unlink_own_wine",
  suggest_merge: "suggest_wine_merge", decide_merge: "decide_wine_merge", check_wine: "check_wine_page",
} as const satisfies Record<WinesCommand["kind"], string>;
/** Whether the database can do it. Nothing adds a wine from LWIN yet. */
export const isConnected = ({ command }: WinesRequest): boolean => !(command.kind === "add_wine" && "catalog" in command.wine && command.wine.catalog !== "xwines");

/** Runs commands for one person. `rpc` carries their token, from which the database reads who they are, and `accountId` is its owner. */
export function createWineCommands({ accountId, rpc }: { accountId: string; rpc: MemberRpc }) {
  return {
    async run(request: WinesRequest): Promise<PeopleResult<WinesResult, string>> {
      if (request.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED };
      const { operationKey, command } = request;
      return callMember(rpc, FUNCTIONS[command.kind], { p_operation_key: operationKey, p_command: command },
        winesResultSchema.refine((result) => matchesWinesResult(request, result)), isWinesRefusal);
    },
  };
}
