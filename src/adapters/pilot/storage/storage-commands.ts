import { isMediaRefusal } from "@/domains/pilot/media/port";
import { isStorageRefusal, matchesStorageResult, storageResultSchema, type StorageAnswer, type StorageRequest, type StorageResult } from "@/domains/pilot/storage/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { callMember, type MemberRpc } from "@/lib/pilot/member-rpc";

/** The refusals of `arrange` that are about one bottle. The database names it in the detail of the error. */
const ABOUT_A_BOTTLE = new Set(["STORAGE_NOT_FOUND", "STORAGE_BOTTLE_MOVED", "STORAGE_BOTTLE_NOT_SEALED", "STORAGE_BOTTLE_ELSEWHERE"]);

/**
 * Runs the commands of migration 0210 for one person. `rpc` carries their token, from which the database reads who they are,
 * and `accountId` is its owner. The database checks that the cellar in the request is theirs.
 */
export function createStorageCommands({ accountId, rpc }: { accountId: string; rpc: MemberRpc }) {
  return {
    async run(request: StorageRequest): Promise<StorageAnswer<StorageResult>> {
      if (request.accountId !== accountId) return { ok: false, refusal: ACCOUNT_CHANGED };
      const { tenantId, operationKey, command } = request;
      let detail: unknown;
      const noted: MemberRpc = async (name, args) => {
        const answer = await rpc(name, args);
        detail = (answer.error as { details?: unknown } | null)?.details;
        return answer;
      };
      const result = await callMember(noted, "run_storage_command", { p_tenant_id: tenantId, p_operation_key: operationKey, p_command: command },
        storageResultSchema.refine((result) => matchesStorageResult(request, result)), (code) => isStorageRefusal(code) || isMediaRefusal(code));
      if (result.ok) return result;
      // Only a bottle that this person sent is named back to them.
      const stopped = command.kind === "arrange" && ABOUT_A_BOTTLE.has(result.code) ? command.moves.find(({ bottleId }) => bottleId === detail) : undefined;
      return { ok: false, refusal: result.code, ...(stopped ? { bottleId: stopped.bottleId } : {}) };
    },
  };
}
