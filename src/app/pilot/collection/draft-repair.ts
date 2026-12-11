import { collectionAccessSchema, type CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { collectionStorageKey, readCollectionJournal, type CollectionStorage } from "@/domains/pilot/collection/recovery";

/** Preserve the exact unreadable bytes before a user-requested reset of one verified draft key. */
export async function preserveAndResetCollectionDraft(data: CollectionWorkspace, kind: "form" | "bottle-form",
  expectedRaw: string, replacement: string, storage: CollectionStorage, signal: AbortSignal) {
  const response = await fetch(`/api/pilot/collection?tenantId=${encodeURIComponent(data.scope.tenantId)}&view=recovery-access`,
    { cache: "no-store", credentials: "same-origin", signal });
  const current = collectionAccessSchema.safeParse(await response.json());
  if (signal.aborted || !response.ok || !current.success || current.data.actorUserId !== data.actorUserId
    || current.data.scope.actorId !== data.scope.actorId || current.data.scope.tenantId !== data.scope.tenantId) throw new Error("draft_repair_scope_denied");
  const journal = readCollectionJournal(storage, data);
  if (journal && journal.status !== "confirmed") throw new Error("draft_repair_pending_operation");
  const key = `${collectionStorageKey(data.actorUserId, data.scope.tenantId, data.scope.actorId)}:${kind}`;
  if (storage.getItem(key) !== expectedRaw) throw new Error("draft_repair_changed");
  const preserved = `${key}:preserved:v1:${crypto.randomUUID()}`;
  storage.setItem(preserved, expectedRaw);
  if (storage.getItem(preserved) !== expectedRaw) throw new Error("draft_repair_preserve_failed");
  if (storage.getItem(key) !== expectedRaw) throw new Error("draft_repair_changed");
  storage.setItem(key, replacement);
  if (storage.getItem(key) !== replacement) throw new Error("draft_repair_readback_failed");
}

/** Quota exhaustion never authorizes deleting private drafts or canonical recovery journals. */
export function collectionDraftRepairFailure(error: unknown, label: string): string {
  if (error instanceof Error && error.message === "draft_repair_pending_operation") {
    return "Resolve the retained collection operation using its original identity before resetting this form. The original draft and recovery journal stay retained.";
  }
  const name = error !== null && typeof error === "object" && "name" in error ? error.name : undefined;
  if (name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED") {
    return `Browser storage is full. The original ${label} stays retained; a fresh form could not be safely stored. No recovery journal or preserved copy was deleted. You can still read, export inventory, or leave. Recheck after storage becomes available.`;
  }
  return `The original ${label} could not be safely preserved and reset. Its recovery state remains retained. Recheck storage and collection access; you can still leave.`;
}
