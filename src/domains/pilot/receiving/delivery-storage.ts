import { z } from "zod";
import { receivingId, receivingScopeSchema, receivingStorage, scopeStorageKey, type ReceivingScope, type DraftStorage } from "./review-draft";
import { deliveryDraftSchema, deliveryRowSchema, emptyDelivery, newDeliveryRow, releaseDeliveryRow, type DeliveryDraft, type DeliverySubmission } from "./delivery-review";
import { parseReceivingCsvTable } from "./reviewed-csv";
import type { LookupCandidateView } from "@/app/pilot/receiving/receiving-api";
const legacySchema = z.strictObject({ version: z.literal(1), scope: receivingScopeSchema, text: z.string().max(65536), activeRow: z.number().int().min(2).max(101).nullable(),
  reviews: z.record(z.string(), z.strictObject({ product: z.string().max(200), packageCount: z.string().max(10), sourceRef: z.string().max(400) })).default({}),
  recorded: z.array(z.strictObject({ row: z.number().int().min(2).max(101), receiptId: receivingId })).max(100) });
export const MAX_DELIVERY_DRAFT_BYTES = 1048576;
export type DeliveryPending = { candidate: LookupCandidateView; submission: DeliverySubmission; /** The private cost it is sent with. */ costRecordId?: string };
export type DeliveryDraftSnapshot = Readonly<{ raw: string | null; value: DeliveryDraft }>;
const snapshots = new WeakMap<DeliveryDraftSnapshot, { target: DraftStorage; key: string }>();
function mintSnapshot(target: DraftStorage, key: string, raw: string | null, value: DeliveryDraft): DeliveryDraftSnapshot {
  const snapshot = Object.freeze({ raw, value }); snapshots.set(snapshot, { target, key }); return snapshot;
}
/** The exact storage basis belongs to the displayed editor, including an absent draft. */
export function readDeliveryDraftSnapshot(scope: ReceivingScope, uuid: () => string, target = receivingStorage()): DeliveryDraftSnapshot {
  if (!target) throw new Error("delivery_storage_unavailable");
  const key = scopeStorageKey(scope, "delivery"), before = target.getItem(key);
  const value = readDeliveryDraft(scope, uuid, target), raw = target.getItem(key);
  if (raw !== null && new TextEncoder().encode(raw).length > MAX_DELIVERY_DRAFT_BYTES) throw new Error("delivery_storage_oversized");
  if ((before !== null && before !== raw) || (raw !== null && JSON.stringify(deliveryDraftSchema.parse(JSON.parse(raw))) !== JSON.stringify(value))) throw new Error("delivery_storage_changed");
  return mintSnapshot(target, key, raw, value);
}
/** True when this device's delivery list already holds the receipt as saved, or as a row with none accepted. */
export function isFinishedReceipt(scope: ReceivingScope, operationKey: string): boolean {
  try { return readDeliveryDraft(scope, () => crypto.randomUUID()).rows.some(row => row.operationKey === operationKey && ["recorded", "legacy_recorded", "zero"].includes(row.status)); } catch { return false; }
}
/** The private cost that a frozen row of this browser's list is being sent with, for when its own reference is gone. */
export function waitingCostRecord(scope: ReceivingScope): string | null {
  try { return readDeliveryDraft(scope, () => crypto.randomUUID()).rows.find(row => (row.status === "prepared" || row.status === "legacy_pending") && row.costRecordId)?.costRecordId ?? null; } catch { return null; }
}
/** True only when the list holds this receipt as saved to stock, so another copy of its request has nothing left to do. */
export function isRecordedReceipt(scope: ReceivingScope, operationKey: string): boolean {
  try { return readDeliveryDraft(scope, () => crypto.randomUUID()).rows.some(row => row.operationKey === operationKey && row.receipt?.operationKey === operationKey); } catch { return false; }
}
export function saveDeliveryDraftAgainst(snapshot: DeliveryDraftSnapshot, draft: DeliveryDraft,
  target: DraftStorage | null = receivingStorage(), allowReset = false): DeliveryDraftSnapshot | null {
  try {
    const owner = snapshots.get(snapshot), value = deliveryDraftSchema.parse(draft);
    if (!target || !owner || owner.target !== target || owner.key !== scopeStorageKey(value.scope, "delivery")) return null;
    if (!writeDeliveryDraft(value, target, allowReset, snapshot.raw)) return null;
    return mintSnapshot(target, owner.key, JSON.stringify(value), value);
  } catch { return null; }
}
/** True when the stored list is no longer the one this editor started from, so a refused save is another tab's change and not a browser that can't keep anything. */
export function deliveryChangedElsewhere(snapshot: DeliveryDraftSnapshot): boolean {
  const owner = snapshots.get(snapshot);
  try { return owner !== undefined && owner.target.getItem(owner.key) !== snapshot.raw; } catch { return false; }
}
export function safeDeliverySubmission(value: { operationKey: string; approvalId: string; packageId: string; packageCount: number; packageVolumeMl: number; sourceRef: string; expectedActorUserId?: string }): DeliverySubmission {
  // Explicit projection. Never serialize private cost, currency, private request or digest.
  return { operationKey: value.operationKey, approvalId: value.approvalId, packageId: value.packageId, packageCount: value.packageCount,
    packageVolumeMl: value.packageVolumeMl, sourceRef: value.sourceRef, expectedActorUserId: receivingId.parse(value.expectedActorUserId) };
}
/** Gives a request that came back its row. `uuid` is asked only for a new row whose usual id another row of the list already has. */
export function adoptLegacyPending(draft: DeliveryDraft, pending: DeliveryPending, uuid: () => string = () => crypto.randomUUID()): DeliveryDraft {
  const { operationKey } = pending.submission, mark = pending.costRecordId ? { costRecordId: pending.costRecordId } : {};
  // A new search gives a row a new key and keeps its id. The same wine under the old key is still this row, not a second one.
  const existing = draft.rows.find(row => row.operationKey === operationKey)
    ?? draft.rows.find(row => row.id === operationKey && row.status === "review" && row.candidate?.approvalId === pending.submission.approvalId);
  if (existing) {
    if (existing.submission && JSON.stringify(existing.submission) === JSON.stringify(pending.submission)) {
      // Frozen before rows were marked. The mark is what lets it open again if this cost is given up.
      if (!pending.costRecordId || existing.costRecordId !== undefined || existing.receipt) return draft;
      return deliveryDraftSchema.parse({ ...draft, rows: draft.rows.map(row => row === existing ? { ...row, ...mark } : row) });
    }
    if (existing.status !== "review" || draft.rows.some(row => row.status === "prepared" || row.status === "legacy_pending")) throw new Error("delivery_pending_conflict");
    // Another browser sent this row meanwhile. The request that went out is what may be in stock, so it replaces what is written here.
    const sent = { ...existing, accepted: String(pending.submission.packageCount), sourceRef: pending.submission.sourceRef, candidate: pending.candidate, operationKey, status: "legacy_pending" as const, submission: pending.submission, confirmedRevision: null, ...mark };
    return deliveryDraftSchema.parse({ ...draft, rows: draft.rows.map(row => row.id === sent.id ? sent : row), activeRowId: sent.id });
  }
  if (draft.rows.length >= 101 || draft.rows.some(row => row.status === "prepared" || row.status === "legacy_pending")) throw new Error("delivery_pending_conflict");
  const sourceRow = Array.from({ length: 101 }, (_, index) => index + 1).find(index => !draft.rows.some(row => row.sourceRow === index));
  if (!sourceRow) throw new Error("delivery_pending_conflict");
  const row = { ...newDeliveryRow(freeRowId(draft, operationKey, uuid), sourceRow, pending.candidate.wineName, pending.submission.sourceRef),
    accepted: String(pending.submission.packageCount), candidate: pending.candidate, operationKey, status: "legacy_pending" as const, submission: pending.submission, ...mark };
  return deliveryDraftSchema.parse({ ...draft, rows: [...draft.rows, row], activeRowId: row.id });
}
/** A row is usually named after its first operation key. After a new search that name can belong to a row with another key. */
export function freeRowId(draft: DeliveryDraft, operationKey: string, uuid: () => string): string {
  return draft.rows.some(row => row.id === operationKey) ? uuid() : operationKey;
}
export function readDeliveryDraft(scope: ReceivingScope, uuid: () => string, target = receivingStorage()): DeliveryDraft {
  if (!target) throw new Error("delivery_storage_unavailable");
  const raw = target.getItem(scopeStorageKey(scope, "delivery"));
  if (raw !== null) {
    if (new TextEncoder().encode(raw).length > MAX_DELIVERY_DRAFT_BYTES) throw new Error("delivery_storage_oversized");
    const parsed = deliveryDraftSchema.parse(JSON.parse(raw));
    if (JSON.stringify(parsed.scope) !== JSON.stringify(scope)) throw new Error("delivery_scope_mismatch"); return parsed;
  }
  const previous = target.getItem(scopeStorageKey(scope, "csv"));
  if (previous === null) return emptyDelivery(scope);
  const legacy = legacySchema.parse(JSON.parse(previous));
  if (JSON.stringify(legacy.scope) !== JSON.stringify(scope)) throw new Error("delivery_scope_mismatch");
  if (!legacy.text) return emptyDelivery(scope);
  const cells = parseReceivingCsvTable(legacy.text);
  if (cells[0]?.join(",") !== "product,package_count,source_ref") throw new Error("Use headers product,package_count,source_ref in that order.");
  if (cells.length < 2) throw new Error("Add at least one delivery row.");
  const rows = cells.slice(1).map((fields, index) => {
    if (fields.length !== 3) throw new Error(`CSV row ${index + 2} has an unexpected number of cells.`);
    const [rawProduct, rawCount, rawSourceRef] = fields.map(value => value.trim());
    const sourceRow = index + 2;
    const old = legacy.reviews[String(sourceRow)], receipt = legacy.recorded.find(item => item.row === sourceRow);
    const base = newDeliveryRow(uuid(), sourceRow, old?.product ?? rawProduct, old?.sourceRef ?? rawSourceRef);
    // Old package_count was not a proven planned/arrived observation. Retain it
    // as legacy metadata; every unsent row needs explicit discrepancy input.
    return deliveryRowSchema.parse({
      ...base,
      sourceProduct: rawProduct.slice(0, 200),
      legacyReview: old ?? { product: rawProduct, packageCount: rawCount, sourceRef: rawSourceRef },
      status: receipt ? "legacy_recorded" : "review",
      legacyReceiptId: receipt?.receiptId ?? null,
    });
  });
  const migrated = deliveryDraftSchema.parse({
    version: 2,
    scope,
    kind: "csv",
    sourceText: legacy.text,
    activeRowId: rows.find(row => row.sourceRow === legacy.activeRow)?.id ?? null,
    rows,
  });
  if (!saveDeliveryDraft(migrated, target)) throw new Error("delivery_migration_not_retained");
  return migrated;
}
export function saveDeliveryDraft(draft: DeliveryDraft, target: DraftStorage | null = receivingStorage(), allowReset = false): boolean {
  // Convenience for first retention/migration only. Existing editors must supply
  // their original minted snapshot rather than adopt another tab's latest bytes.
  return writeDeliveryDraft(draft, target, allowReset, null);
}
function writeDeliveryDraft(draft: DeliveryDraft, target: DraftStorage | null, allowReset: boolean, expectedRaw: string | null): boolean {
  if (!target) return false;
  try {
    const value = deliveryDraftSchema.parse(draft), raw = JSON.stringify(value);
    if (new TextEncoder().encode(raw).length > MAX_DELIVERY_DRAFT_BYTES) return false;
    const key = scopeStorageKey(value.scope, "delivery"), previousRaw = target.getItem(key);
    if (previousRaw !== expectedRaw) return false;
    if (previousRaw !== null) {
      if (new TextEncoder().encode(previousRaw).length > MAX_DELIVERY_DRAFT_BYTES) return false;
      const previous = deliveryDraftSchema.parse(JSON.parse(previousRaw));
      if (JSON.stringify(previous.scope) !== JSON.stringify(value.scope)) return false;
      if (allowReset && !previous.rows.some(row => ["prepared", "legacy_pending"].includes(row.status)) && value.rows.length === 0) { /* Explicit new-delivery action. */ }
      else for (const old of previous.rows.filter(row => row.status !== "review")) {
        const next = value.rows.find(row => row.id === old.id); if (!next) return false;
        // Safety of this arm rests on its callers: each holds the ledger's refusal or the server's word that the row's cost was given up. Only `reopenRow` has no proof:
        // a person looked at the past receipts first, and the row gets a new key. Do not add a caller without one of these.
        if (["prepared", "legacy_pending"].includes(old.status) && next.status === "review") { if (JSON.stringify(next) !== JSON.stringify(releaseDeliveryRow(old))) return false; } // only the exact release
        else if (["prepared", "legacy_pending"].includes(old.status)) {
          // An unmarked row may get the mark of its cost. A mark never changes and never goes away here.
          const marked = old.costRecordId ?? next.costRecordId, normalized = (row: typeof old) => ({ ...row, ...(row === old && marked ? { costRecordId: marked } : {}), status: "prepared", receipt: null, legacyReceiptId: null });
          if (!([old.status, old.status === "prepared" ? "recorded" : "legacy_recorded"].includes(next.status)) || JSON.stringify(normalized(old)) !== JSON.stringify(normalized(next))) return false;
        } else if (JSON.stringify(old) !== JSON.stringify(next)) return false;
      }
    }
    if (target.getItem(key) !== previousRaw) return false;
    target.setItem(key, raw); return target.getItem(key) === raw;
  } catch { return false; }
}
