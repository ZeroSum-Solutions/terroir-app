import { z } from "zod";

import { custodyId, custodyScopeSchema, parseContract, sameScope, type CustodyScope } from "./contract";
import { canonicalCountPayload, countCommandSchema, matchCountReceipt, type CountCommand } from "./count-command";

export type DraftStorage = Pick<Storage, "getItem" | "setItem">;
export type DraftFailure = "unavailable" | "missing" | "corrupt" | "context_mismatch" | "collision" | "readback";
export type DraftResult = { ok: true; draft: FrozenCountDraft } | { ok: false; reason: DraftFailure };
const timestamp = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const draftSchema = z.strictObject({
  version: z.literal(1), command: countCommandSchema, canonicalPayload: z.string(),
  status: z.enum(["prepared", "uncertain", "stale", "conflict", "confirmed"]),
  createdAtMs: timestamp, observedAtMs: timestamp,
}).refine((draft) => draft.canonicalPayload === canonicalCountPayload(draft.command)
  && draft.observedAtMs >= draft.createdAtMs);
export type FrozenCountDraft = z.infer<typeof draftSchema>;

export function countDraftKey(currentScope: unknown, operationKey: unknown): string {
  const scope = parseContract(custodyScopeSchema, currentScope);
  const key = parseContract(custodyId, operationKey);
  return `terroir:count:v1:${scope.actorId}:${scope.tenantId}:${scope.venueId}:${key}`;
}

function commandScope(command: CountCommand): CustodyScope {
  return { actorId: command.actorId, tenantId: command.tenantId, venueId: command.venueId };
}

export function readCountDraft(
  storage: DraftStorage | null, currentScope: unknown, operationKey: unknown,
): DraftResult {
  if (!storage) return { ok: false, reason: "unavailable" };
  try {
    const scope = parseContract(custodyScopeSchema, currentScope);
    const key = parseContract(custodyId, operationKey);
    const raw = storage.getItem(countDraftKey(scope, key));
    if (raw === null) return { ok: false, reason: "missing" };
    let value: unknown;
    try { value = JSON.parse(raw); } catch { return { ok: false, reason: "corrupt" }; }
    const parsed = draftSchema.safeParse(value);
    if (!parsed.success) return { ok: false, reason: "corrupt" };
    if (!sameScope(parsed.data.command, scope) || parsed.data.command.operationKey !== key) {
      return { ok: false, reason: "context_mismatch" };
    }
    return { ok: true, draft: parsed.data };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

function writeDraft(storage: DraftStorage, draft: FrozenCountDraft): DraftResult {
  const parsed = draftSchema.safeParse(draft);
  if (!parsed.success) return { ok: false, reason: "corrupt" };
  try {
    const key = countDraftKey(commandScope(draft.command), draft.command.operationKey);
    const raw = JSON.stringify(parsed.data);
    storage.setItem(key, raw);
    if (storage.getItem(key) !== raw) return { ok: false, reason: "readback" };
    return { ok: true, draft: parsed.data };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

/** Freeze before transport; an existing operation never accepts a changed payload. */
export function freezeCountDraft(storage: DraftStorage | null, value: unknown, now: number): DraftResult {
  if (!storage) return { ok: false, reason: "unavailable" };
  const command = countCommandSchema.safeParse(value);
  if (!command.success || !timestamp.safeParse(now).success) return { ok: false, reason: "corrupt" };
  const existing = readCountDraft(storage, commandScope(command.data), command.data.operationKey);
  const canonicalPayload = canonicalCountPayload(command.data);
  if (existing.ok) {
    return existing.draft.canonicalPayload === canonicalPayload
      ? existing : { ok: false, reason: "collision" };
  }
  if (existing.reason !== "missing") return existing;
  return writeDraft(storage, { version: 1, command: command.data, canonicalPayload,
    status: "prepared", createdAtMs: now, observedAtMs: now });
}

/** Uncertain/stale/conflicting submissions stay frozen indefinitely; no TTL erases them. */
export function retainCountOutcome(
  storage: DraftStorage | null, value: unknown,
  status: "uncertain" | "stale" | "conflict", observedAtMs: number,
): DraftResult {
  if (!z.enum(["uncertain", "stale", "conflict"]).safeParse(status).success) {
    return { ok: false, reason: "corrupt" };
  }
  const command = countCommandSchema.safeParse(value);
  if (!command.success) return { ok: false, reason: "corrupt" };
  const existing = readCountDraft(storage, commandScope(command.data), command.data.operationKey);
  if (!existing.ok) return existing;
  if (existing.draft.canonicalPayload !== canonicalCountPayload(command.data)) {
    return { ok: false, reason: "collision" };
  }
  if (existing.draft.status === "confirmed") return existing;
  if (status === "uncertain" && (existing.draft.status === "stale" || existing.draft.status === "conflict")) {
    return existing;
  }
  if (!timestamp.safeParse(observedAtMs).success || observedAtMs < existing.draft.observedAtMs) {
    return { ok: false, reason: "corrupt" };
  }
  return writeDraft(storage!, { ...existing.draft, status, observedAtMs });
}

export function confirmCountDraft(
  storage: DraftStorage | null, value: unknown, receipt: unknown, observedAtMs: number,
): DraftResult {
  const command = countCommandSchema.safeParse(value);
  if (!command.success || !matchCountReceipt(command.data, receipt)) return { ok: false, reason: "corrupt" };
  const existing = readCountDraft(storage, commandScope(command.data), command.data.operationKey);
  if (!existing.ok) return existing;
  if (existing.draft.canonicalPayload !== canonicalCountPayload(command.data)) {
    return { ok: false, reason: "collision" };
  }
  if (existing.draft.status === "confirmed") return existing;
  if (!timestamp.safeParse(observedAtMs).success || observedAtMs < existing.draft.observedAtMs) {
    return { ok: false, reason: "corrupt" };
  }
  return writeDraft(storage!, { ...existing.draft, status: "confirmed", observedAtMs });
}
