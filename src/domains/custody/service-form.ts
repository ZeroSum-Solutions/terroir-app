import { z } from "zod";
import { custodyId, custodyScopeSchema, sameScope, type CustodyScope } from "./contract";
import { physicalBottleSchema } from "./physical-command";
import type { RecoveryStorage } from "./physical-recovery";
import { compReasonSchema, writeOffReasonSchema } from "./write-off";

export const bottleFormSchema = z.strictObject({
  bottle: physicalBottleSchema, action: z.enum(["", "open", "pour", "waste", "close", "undo", "write_off", "sell_bottle"]),
  amount: z.string().max(10), reason: z.string().max(500), sameBottlePresent: z.boolean(),
  preservationMethod: z.enum(["none", "coravin", "argon", "vacuum"]),
  /** Why a bottle is written off. `reason` above holds its note. */
  writeOffReason: writeOffReasonSchema.optional(),
  /** A pour given away. Only a choice until it is confirmed: what is sent comes from service-sent.ts. Earlier entries carry a key here; it is never used. */
  comp: z.strictObject({ operationKey: custodyId.optional(), reason: compReasonSchema, note: z.string().max(500) }).optional(),
});
export const serviceFormSchema = z.strictObject({ version: z.literal(1), actorUserId: custodyId,
  scope: custodyScopeSchema, selectedId: custodyId.nullable(), forms: z.record(custodyId, bottleFormSchema),
}).superRefine((value, ctx) => {
  if (Object.keys(value.forms).length > 1000 || Object.entries(value.forms).some(([id, form]) => form.bottle.bottleId !== id
    || form.bottle.tenantId !== value.scope.tenantId || form.bottle.venueId !== value.scope.venueId)) {
    ctx.addIssue({ code: "custom", message: "Invalid bottle-bound draft" });
  }
});
export type ServiceForm = z.infer<typeof serviceFormSchema>;
export type BottleForm = z.infer<typeof bottleFormSchema>;
export function serviceFormKey(actorUserId: string, scope: CustodyScope) { const user = custodyId.parse(actorUserId), context = custodyScopeSchema.parse(scope); return `terroir:service-form:v1:${user}:${context.actorId}:${context.tenantId}:${context.venueId}`; }
export const MAX_SERVICE_FORM_BYTES = 4 * 1024 * 1024;
export function decodeServiceForm(raw: string | null, actorUserId: string, scope: CustodyScope): ServiceForm | null {
  if (raw === null) return null;
  if (raw.length > MAX_SERVICE_FORM_BYTES || new TextEncoder().encode(raw).length > MAX_SERVICE_FORM_BYTES) throw new Error("service_form_oversized");
  const form = serviceFormSchema.parse(JSON.parse(raw));
  if (form.actorUserId !== actorUserId || !sameScope(form.scope, scope)) throw new Error("service_context_mismatch");
  return form;
}
export type ServiceFormSnapshot = Readonly<{ key: string; raw: string | null; value: ServiceForm | null }>;
const snapshots = new WeakSet<object>();
function mint(key: string, raw: string | null, value: ServiceForm | null): ServiceFormSnapshot {
  const token = Object.freeze({ key, raw, value }); snapshots.add(token); return token;
}
export function readServiceFormSnapshot(storage: Pick<RecoveryStorage, "getItem"> | null, actorUserId: string, scope: CustodyScope): ServiceFormSnapshot {
  if (!storage) throw new Error("storage_unavailable");
  const key = serviceFormKey(actorUserId, scope), raw = storage.getItem(key);
  return mint(key, raw, decodeServiceForm(raw, actorUserId, scope));
}
export function readServiceForm(storage: RecoveryStorage | null, actorUserId: string, scope: CustodyScope): ServiceForm | null {
  return readServiceFormSnapshot(storage, actorUserId, scope).value;
}
/** Consume the caller's original raw basis. Never adopt another window's record. */
export function saveServiceFormAgainst(storage: RecoveryStorage | null, expected: ServiceFormSnapshot, value: ServiceForm): ServiceFormSnapshot | null {
  if (!storage || !snapshots.has(expected)) return null;
  try {
    const parsed = serviceFormSchema.parse(value), key = serviceFormKey(parsed.actorUserId, parsed.scope), raw = JSON.stringify(parsed);
    decodeServiceForm(raw, parsed.actorUserId, parsed.scope);
    if (key !== expected.key) return null;
    const intended = mint(key, raw, parsed);
    if (storage.getItem(key) !== expected.raw) return null;
    storage.setItem(key, raw);
    if (storage.getItem(key) !== raw) return null;
    return intended;
  } catch { return null; }
}
/** Compatibility for fixtures/inactive callers. Active editors carry their prior token. */
export function saveServiceForm(storage: RecoveryStorage | null, value: ServiceForm): boolean {
  try { return saveServiceFormAgainst(storage, readServiceFormSnapshot(storage, value.actorUserId, value.scope), value) !== null; }
  catch { return false; }
}
const ML: readonly BottleForm["action"][] = ["pour", "waste"];
/** What was filled in for one action means something else for another, so choosing another drops it. Only an amount carries over between a pour and waste. */
export function changeBottleForm(current: BottleForm, patch: Partial<BottleForm>): BottleForm {
  const changed = patch.action !== undefined && (patch.action !== current.action || !!formContradiction(current));
  const { writeOffReason, comp, ...rest } = { ...current, ...(changed ? { amount: ML.includes(current.action) && ML.includes(patch.action!) ? current.amount : "", reason: "", sameBottlePresent: false,
    preservationMethod: "none" as const, writeOffReason: undefined, comp: undefined } : {}), ...patch };
  return { ...rest, ...(writeOffReason ? { writeOffReason } : {}), ...(comp ? { comp } : {}) };
}
/** A saved entry that says two things at once. It is kept for a person to decide and never sent. */
export function formContradiction(form: BottleForm): "comp" | "reason" | null {
  return form.comp && form.action !== "pour" ? "comp" : form.writeOffReason && form.action !== "write_off" ? "reason" : null;
}
export function serviceFormMeaningful(form: BottleForm) {
  return form.action !== "" || form.amount !== "" || form.reason !== "" || form.sameBottlePresent || form.preservationMethod !== "none"
    || form.writeOffReason !== undefined || form.comp !== undefined;
}
