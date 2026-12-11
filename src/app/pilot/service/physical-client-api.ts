import { z } from "zod";
import { assertCountDispatch, countRequestSha256, type CountDispatch } from "@/domains/custody/count-dispatch";
import { custodyId, custodyScopeSchema, sameScope } from "@/domains/custody/contract";
import { canonicalPhysicalRequest, matchesPhysicalReceipt, type PhysicalRequest } from "@/domains/custody/physical-request";
import { stockWorkspaceSchema } from "@/domains/custody/stock-read";

export type VenueSelection = { businessId: string; venueId: string };
const contextSchema = z.object({ businessId: custodyId, venueId: custodyId, businessName: z.string(), venueName: z.string() });
const choicesSchema = z.object({ code: z.literal("pilot_context_required"), contexts: z.array(contextSchema).min(1) });
export type StockLoad = { kind: "loaded"; data: z.infer<typeof stockWorkspaceSchema> }
  | { kind: "choices"; contexts: z.infer<typeof contextSchema>[] }
  | { kind: "unavailable" | "signed-out" | "denied" };
export function scopeQuery(selection?: VenueSelection): string {
  return selection ? `?businessId=${encodeURIComponent(selection.businessId)}&venueId=${encodeURIComponent(selection.venueId)}` : "";
}
export async function loadStock(selection?: VenueSelection, signal?: AbortSignal): Promise<StockLoad> {
  try {
    const response = await fetch(`/api/pilot/stock${scopeQuery(selection)}`, { signal, cache: "no-store" });
    if (response.status === 401) return { kind: "signed-out" };
    if (response.status === 403) return { kind: "denied" };
    const body: unknown = await response.json();
    if (response.status === 409) {
      const choices = choicesSchema.safeParse(body);
      return choices.success ? { kind: "choices", contexts: choices.data.contexts } : { kind: "unavailable" };
    }
    const parsed = stockWorkspaceSchema.safeParse(body);
    if (!response.ok || !parsed.success) return { kind: "unavailable" };
    if (selection && (parsed.data.scope.tenantId !== selection.businessId || parsed.data.scope.venueId !== selection.venueId)) return { kind: "unavailable" };
    return { kind: "loaded", data: parsed.data };
  } catch { return { kind: "unavailable" }; }
}
const replySchema = z.strictObject({ actorUserId: custodyId, scope: custodyScopeSchema,
  operationKey: custodyId, canonicalRequest: z.string(), receipt: z.unknown() });
export type TransportOutcome = { kind: "confirmed"; receipt: unknown }
  | { kind: "uncertain" | "stale" | "conflict" | "blocked" };
export async function sendPhysicalRequest(request: PhysicalRequest, count?: { token: CountDispatch; guard: () => boolean; sha?: typeof countRequestSha256 }, beforeSend?:()=>boolean): Promise<TransportOutcome> {
  const endpoint = request.action === "count" || request.action === "begin_count" ? "count" : "service";
  try {
    const bodyText = canonicalPhysicalRequest(request);
    const url = `/api/pilot/${endpoint}${scopeQuery({ businessId: request.scope.tenantId, venueId: request.scope.venueId })}`;
    const options = { method: "POST", headers: { "Content-Type": "application/json" }, body: bodyText, cache: "no-store" as const };
    if (endpoint === "count") {
      if (count) assertCountDispatch(count.token);
      if (!count || count.token.body !== bodyText || count.token.request !== request
        || await (count.sha ?? countRequestSha256)(bodyText) !== count.token.sha256) return { kind: "blocked" };
      // Last synchronous observation; fetch immediately follows. Storage and HTTP
      // have no shared transaction, so this makes no cross-tab atomicity claim.
      if (count.guard() !== true) return { kind: "blocked" };
    }
    if(endpoint!=="count"){try{if(beforeSend&&beforeSend()!==true)return {kind:"blocked"};}catch{return {kind:"blocked"};}}
    const response = await fetch(url, options);
    const body: unknown = await response.json();
    if (response.status === 409) {
      const code = z.object({ code: z.string() }).safeParse(body);
      if (code.success && ["PHYSICAL_STALE_STATE", "PHYSICAL_COUNT_STALE_CUTOFF", "PHYSICAL_INSUFFICIENT_VOLUME", "PHYSICAL_EXPLICIT_WASTE_REQUIRED", "PHYSICAL_REVERSAL_INVALID"].includes(code.data.code)) return { kind: "stale" };
      if (code.success && ["PHYSICAL_OPERATION_CONFLICT","PHYSICAL_IDENTITY_MISMATCH"].includes(code.data.code)) return { kind: "conflict" };
    }
    const result = replySchema.safeParse(body);
    if (!response.ok || !result.success) return { kind: "uncertain" };
    if (result.data.actorUserId !== request.actorUserId || !sameScope(result.data.scope, request.scope)
      || result.data.operationKey !== request.operationKey || result.data.canonicalRequest !== canonicalPhysicalRequest(request)
      || !matchesPhysicalReceipt(request, result.data.receipt)) return { kind: "uncertain" };
    return { kind: "confirmed", receipt: result.data.receipt };
  } catch { return { kind: "uncertain" }; }
}
