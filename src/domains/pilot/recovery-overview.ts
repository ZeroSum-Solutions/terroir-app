import { readPhysicalJournal, type RecoveryStorage } from "@/domains/custody/physical-recovery";
import { readServiceForm } from "@/domains/custody/service-form";
import { readCountForm, isCountSessionRetired } from "@/domains/custody/count-form";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { readCollectionJournal } from "./collection/recovery";
import type { CollectionWorkspace } from "./collection/contract";
import { readAdviceDraft } from "./advice/recovery";
import type { AdviceScope } from "./advice/contract";
import { readPosRecovery } from "./pos/recovery";
import type { CustodyScope } from "@/domains/custody/contract";
import { readReceivingDraft, type ReceivingScope } from "./receiving/review-draft";
import { readCorrectionState } from "./receiving/correction-recovery";

export type RecoveryStatus = "none" | "draft" | "retained" | "confirmed" | "review" | "unknown";
export type RecoverySummary = { status: RecoveryStatus; message: string };
export const UNKNOWN_RECOVERY: RecoverySummary = { status: "unknown", message: "Recovery cannot be checked. Open this task to review access or browser storage." };
export function readOnlyStorage(storage: Pick<Storage, "getItem">): RecoveryStorage {
  return { getItem: key => storage.getItem(key), setItem: () => { throw new Error("read_only_overview"); }, removeItem: () => { throw new Error("read_only_overview"); } };
}
function journalSummary(status: string | undefined): RecoverySummary | null {
  if (!status) return null;
  if (status === "confirmed") return { status: "confirmed", message: "A matching receipt is retained on this browser. This is not a fresh server receipt check." };
  if (["stale", "conflict", "rejected"].includes(status)) return { status: "review", message: "A rejected or stale attempt needs review in its original task." };
  return { status: "retained", message: "An exact attempt is retained. Its server outcome needs confirmation in the original task." };
}
function combineDraft(retained: RecoverySummary | null, hasDraft: boolean): RecoverySummary {
  if (retained && retained.status !== "confirmed") return retained;
  if (hasDraft) return retained ? { status: "draft", message: "An edited draft and a matching receipt are retained. Review the original task before submitting." } : DRAFT;
  return retained ?? NONE;
}
const NONE: RecoverySummary = { status: "none", message: "No retained attempt or reviewed draft was found in this task's checked stores." };
const DRAFT: RecoverySummary = { status: "draft", message: "An edited draft is retained. Review current stock before submitting." };
export function physicalSummary(storage: RecoveryStorage | null, fresh: StockWorkspace, channel: "service" | "count"): RecoverySummary {
  try {
    const read = readPhysicalJournal(storage, fresh.actorUserId, fresh.scope, channel);
    if (!read.ok) return UNKNOWN_RECOVERY;
    const retained = journalSummary(read.journal?.status);
    if (retained && retained.status !== "confirmed") return retained;
    if (channel === "service") { const form = readServiceForm(storage, fresh.actorUserId, fresh.scope); return combineDraft(retained, !!form && Object.keys(form.forms).length > 0); }
    const form = readCountForm(storage, fresh.actorUserId, fresh.scope);
    return combineDraft(retained, !!form && !isCountSessionRetired(storage, fresh.actorUserId, fresh.scope, form.session.sessionId));
  } catch { return UNKNOWN_RECOVERY; }
}
export function collectionSummary(storage: RecoveryStorage | null, fresh: CollectionWorkspace): RecoverySummary {
  if (!storage) return UNKNOWN_RECOVERY;
  try { return journalSummary(readCollectionJournal(storage, fresh)?.status) ?? { status: "none", message: "No retained bottle operation found. Unsubmitted collection forms are reviewed in Collection." }; }
  catch { return UNKNOWN_RECOVERY; }
}
export function adviceSummary(storage: RecoveryStorage | null, fresh: AdviceScope): RecoverySummary {
  if (!storage) return UNKNOWN_RECOVERY;
  try { const draft = readAdviceDraft(fresh, storage); return combineDraft(journalSummary(draft.journal?.status), !!(draft.selectedPackageIds?.length || draft.query.trim() || draft.assertion.packageId || draft.assertion.sourceRef.trim())); }
  catch { return UNKNOWN_RECOVERY; }
}
export function posSummary(storage: RecoveryStorage | null, actorUserId: string, scope: CustodyScope): RecoverySummary {
  if (!storage) return UNKNOWN_RECOVERY;
  try { const value = readPosRecovery(actorUserId, scope, storage); return combineDraft(journalSummary(value.journal?.status), !!(value.draft.sourceEventId || value.draft.packageId || value.draft.sourceRef)); }
  catch { return UNKNOWN_RECOVERY; }
}
export function receivingSummary(storage: RecoveryStorage | null, scope: ReceivingScope, pending: "none" | "pending" | "blocked"): RecoverySummary {
  if (pending === "blocked") return UNKNOWN_RECOVERY;
  if (pending === "pending") return journalSummary("uncertain")!;
  try { const draft = readReceivingDraft(scope, storage); return draft && (draft.query || draft.sourceRef || draft.attempt) ? DRAFT : NONE; }
  catch { return UNKNOWN_RECOVERY; }
}
export function correctionSummary(storage: RecoveryStorage | null, scope: ReceivingScope): RecoverySummary {
  if (!storage) return UNKNOWN_RECOVERY;
  try { const value = readCorrectionState(scope, storage); return combineDraft(journalSummary(value.journal?.status), !!value.draft); }
  catch { return UNKNOWN_RECOVERY; }
}
