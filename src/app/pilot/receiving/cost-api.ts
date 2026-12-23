import { z } from "zod";
import { readFetch } from "@/lib/pilot/read-fetch";
import { costDraftWriteSchema, privateCostRecordSchema, type PrivateCostRecord } from "@/domains/pilot/receiving/cost-contract";
import { receivingId, receivingScopeSchema, receivingStorage, scopeStorageKey, type ReceivingScope, type DraftStorage } from "@/domains/pilot/receiving/review-draft";

export class CostAccessError extends Error { constructor() { super("cost_access_denied"); this.name = "CostAccessError"; } }
const permissionSchema = z.strictObject({ scope: receivingScopeSchema, canEnterAndViewCost: z.boolean() });
const responseSchema = z.strictObject({ scope: receivingScopeSchema, record: privateCostRecordSchema.nullable() });
const pointerSchema = z.strictObject({ version: z.literal(1), scope: receivingScopeSchema,
  id: receivingId, revision: z.number().int().positive(), state: z.enum(["draft", "prepared", "recorded"]) });
export type CostPointer = z.infer<typeof pointerSchema>;
export function costQuery(scope: ReceivingScope): string { return `?businessId=${encodeURIComponent(scope.businessId)}&venueId=${encodeURIComponent(scope.venueId)}`; }
function sameScope(left: ReceivingScope, right: ReceivingScope) { return JSON.stringify(left) === JSON.stringify(right); }
async function response(request: Promise<Response>) {
  const result = await request;
  if (result.status === 401 || result.status === 403) throw new CostAccessError();
  if (!result.ok) throw new Error("cost_recovery_unavailable");
  return result.json();
}
export async function loadCostPermission(scope: ReceivingScope): Promise<boolean> {
  const data = permissionSchema.parse(await response(readFetch(`/api/pilot/receiving/cost-permission${costQuery(scope)}`, { cache: "no-store" })));
  if (!sameScope(data.scope, scope)) throw new CostAccessError();
  return data.canEnterAndViewCost;
}
export async function readPrivateCost(scope: ReceivingScope, id?: string): Promise<PrivateCostRecord | null> {
  const data = responseSchema.parse(await response(readFetch(`/api/pilot/receiving/cost-draft${costQuery(scope)}${id ? `&id=${encodeURIComponent(id)}` : ""}`, { cache: "no-store" })));
  if (!sameScope(data.scope, scope) || data.record && !sameScope(data.record.scope, scope)) throw new CostAccessError();
  return data.record;
}
export async function writePrivateCost(scope: ReceivingScope, command: z.infer<typeof costDraftWriteSchema>): Promise<PrivateCostRecord> {
  const data = responseSchema.parse(await response(fetch(`/api/pilot/receiving/cost-draft${costQuery(scope)}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", body: JSON.stringify(costDraftWriteSchema.parse(command)),
  })));
  if (!sameScope(data.scope, scope) || !data.record || !sameScope(data.record.scope, scope) || data.record.id !== command.id) throw new CostAccessError();
  return data.record;
}
/** What this browser keeps of a private cost: this reference, and the bare record id on a delivery row that is being sent with it. Neither holds a price, a currency or a cost digest. */
export function saveCostPointer(record: PrivateCostRecord, target = receivingStorage()): boolean {
  if (!target || record.state === "abandoned") return false;
  try {
    const pointer = pointerSchema.parse({ version: 1, scope: record.scope, id: record.id, revision: record.revision, state: record.state });
    const raw = JSON.stringify(pointer), key = scopeStorageKey(pointer.scope, "private-record");
    target.setItem(key, raw); return target.getItem(key) === raw;
  } catch { return false; }
}
export function readCostPointer(scope: ReceivingScope, target = receivingStorage()): CostPointer | null {
  if (!target) throw new Error("cost_pointer_unavailable");
  const raw = target.getItem(scopeStorageKey(scope, "private-record")); if (raw === null) return null;
  if (raw.length > 1024) throw new Error("cost_pointer_invalid");
  const result = pointerSchema.parse(JSON.parse(raw)); if (!sameScope(result.scope, scope)) throw new Error("cost_pointer_mismatch");
  return result;
}
/** Drops this browser's reference to a cost that is gone. A reference to another record belongs to another receipt and stays. */
export function dropCostPointer(scope: ReceivingScope, id: string): void {
  const pointer = readCostPointer(scope);
  if (pointer?.id === id && !clearCostPointer(scope, pointer)) throw new Error("cost_pointer_unavailable");
}
export function clearCostPointer(scope: ReceivingScope, expected: { id: string; revision: number }, target: DraftStorage | null = receivingStorage()): boolean {
  if (!target) return false;
  try {
    const current = readCostPointer(scope, target);
    if (!current || current.id !== expected.id || current.revision !== expected.revision) return false;
    const key = scopeStorageKey(scope, "private-record"); target.removeItem(key); return target.getItem(key) === null;
  } catch { return false; }
}
