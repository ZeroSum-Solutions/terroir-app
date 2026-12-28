import { isMediaRefusal } from "@/domains/pilot/media/port";
import type { PeopleResult } from "@/domains/pilot/people/port";
import { isStorageRefusal, matchesStorageResult, storageResultSchema, type StorageRequest, type StorageResult } from "@/domains/pilot/storage/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { callMember, type MemberRpc } from "@/lib/pilot/member-rpc";

/**
 * Runs the commands of migration 0210 for one person. `rpc` carries their token, from which the database reads who they are,
 * and `accountId` is its owner. The database checks that the cellar in the request is theirs.
 */
export function createStorageCommands({ accountId, rpc }: { accountId: string; rpc: MemberRpc }) {
  return {
    async run(request: StorageRequest): Promise<PeopleResult<StorageResult, string>> {
      if (request.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED };
      const { tenantId, operationKey, command } = request;
      return callMember(rpc, "run_storage_command", { p_tenant_id: tenantId, p_operation_key: operationKey, p_command: command },
        storageResultSchema.refine((result) => matchesStorageResult(request, result)), (code) => isStorageRefusal(code) || isMediaRefusal(code));
    },
  };
}
