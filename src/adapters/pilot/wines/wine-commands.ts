import type { PeopleResult } from "@/domains/pilot/people/port";
import { isWinesRefusal, matchesWinesResult, winesResultSchema, type WinesCommand, type WinesRequest, type WinesResult } from "@/domains/pilot/wines/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { callMember, type MemberRpc } from "@/lib/pilot/member-rpc";

/** The commands that have a database function: migrations 0208, 0209 and 0223. Suggesting and deciding a merge and checking a page have none yet, and of the catalogs only X-Wines is there to add a wine from. */
const FUNCTIONS = { add_wine: "add_wine_page", add_vintage: "add_wine_vintage", link: "link_own_wine", unlink: "unlink_own_wine" } as const;
type Connected = Extract<WinesCommand, { kind: keyof typeof FUNCTIONS }>;
export type ConnectedRequest = WinesRequest & { command: Connected };
export const isConnected = (request: WinesRequest): request is ConnectedRequest => Object.hasOwn(FUNCTIONS, request.command.kind)
  && !(request.command.kind === "add_wine" && "catalog" in request.command.wine && request.command.wine.catalog !== "xwines");

/** Runs commands for one person. `rpc` carries their token, from which the database reads who they are, and `accountId` is its owner. */
export function createWineCommands({ accountId, rpc }: { accountId: string; rpc: MemberRpc }) {
  return {
    async run(request: ConnectedRequest): Promise<PeopleResult<WinesResult, string>> {
      if (request.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED };
      const { operationKey, command } = request;
      return callMember(rpc, FUNCTIONS[command.kind], { p_operation_key: operationKey, p_command: command },
        winesResultSchema.refine((result) => matchesWinesResult(request, result)), isWinesRefusal);
    },
  };
}
