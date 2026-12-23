import { z } from "zod";
import { readFetch } from "@/lib/pilot/read-fetch";
import { assertCountDispatch, countRequestSha256, type CountDispatch } from "@/domains/custody/count-dispatch";
import { custodyId, custodyScopeSchema, sameScope, type CustodyScope } from "@/domains/custody/contract";
import { canonicalPhysicalRequest, matchesPhysicalReceipt, type PhysicalRequest } from "@/domains/custody/physical-request";
import { FINISHED_BOTTLES_MAX, stockTooLargeSchema, stockWorkspaceSchema, type StockWorkspace } from "@/domains/custody/stock-read";

import { refusalKind } from "./physical-refusals";

export type VenueSelection = { businessId: string; venueId: string };
const contextSchema = z.object({ businessId: custodyId, venueId: custodyId, businessName: z.string(), venueName: z.string() });
const choicesSchema = z.object({ code: z.literal("pilot_context_required"), contexts: z.array(contextSchema).min(1) });
/** Why some finished bottles this device names are missing from an answer: their read failed, or there are more than one read takes. */
export type FinishedUnread = "failed" | "too-many";
export type StockLoad = { kind: "loaded"; data: z.infer<typeof stockWorkspaceSchema>; finishedUnread?: FinishedUnread }
  | { kind: "choices"; contexts: z.infer<typeof contextSchema>[] }
  | { kind: "too-large"; actorUserId: string; scope: CustodyScope; message: string }
  | { kind: "unavailable" | "signed-out" | "denied" };
export function scopeQuery(selection?: VenueSelection): string {
  return selection ? `?businessId=${encodeURIComponent(selection.businessId)}&venueId=${encodeURIComponent(selection.venueId)}` : "";
}
export async function loadStock(selection?: VenueSelection, signal?: AbortSignal, finishedIds: readonly string[] = []): Promise<StockLoad> {
  try {
    const base = scopeQuery(selection), finished = finishedIds.map(id => `bottleId=${encodeURIComponent(id)}`).join("&");
    const response = await readFetch(`/api/pilot/stock${base}${finished ? `${base ? "&" : "?"}${finished}` : ""}`, { signal, cache: "no-store" });
    if (response.status === 401) return { kind: "signed-out" };
    if (response.status === 403) return { kind: "denied" };
    const body: unknown = await response.json();
    if (response.status === 409) {
      const choices = choicesSchema.safeParse(body);
      return choices.success ? { kind: "choices", contexts: choices.data.contexts } : { kind: "unavailable" };
    }
    if (response.status === 413) {
      const refused = stockTooLargeSchema.safeParse(body);
      if (!refused.success || selection && (refused.data.scope.tenantId !== selection.businessId || refused.data.scope.venueId !== selection.venueId)) return { kind: "unavailable" };
      return { kind: "too-large", actorUserId: refused.data.actorUserId, scope: refused.data.scope, message: refused.data.message };
    }
    const parsed = stockWorkspaceSchema.safeParse(body);
    if (!response.ok || !parsed.success) return { kind: "unavailable" };
    if (selection && (parsed.data.scope.tenantId !== selection.businessId || parsed.data.scope.venueId !== selection.venueId)) return { kind: "unavailable" };
    return { kind: "loaded", data: parsed.data };
  } catch { return { kind: "unavailable" }; }
}
/**
 * Stock plus the finished bottles this screen still names. Stock lists live bottles only, and what a
 * device still refers to is known only once the reply says whose stock it is, so a bottle missing from
 * the first reply is asked for by id in a second one. `asked` remembers those ids, so later reads take one trip.
 * The second trip is an extra: when it fails, the live stock already read is still returned, marked `finishedUnread`.
 */
export async function loadStockNaming(selection: VenueSelection | undefined, signal: AbortSignal, named: (data: StockWorkspace) => string[], asked: Set<string>): Promise<StockLoad> {
  const sent = new Set(asked);
  const first = await loadStock(selection, signal, [...sent]);
  if (first.kind !== "loaded" || signal.aborted) return first;
  const live = new Set(first.data.bottles.filter(row => row.bottle.status !== "closed").map(row => row.bottle.bottleId));
  // In the caller's order, so past the limit the same ids are kept every time. Ids no longer named drop out.
  const missing = named(first.data).filter(id => !live.has(id)), next = missing.slice(0, FINISHED_BOTTLES_MAX);
  const remember = (ids: string[]) => { asked.clear(); for (const id of ids) asked.add(id); };
  const cut: FinishedUnread | undefined = missing.length > next.length ? "too-many" : undefined;
  // Only ids an answer has covered are remembered: one whose read failed is asked for again next time.
  remember(next.filter(id => sent.has(id)));
  if (next.every(id => sent.has(id))) return answer(first.data, named, cut);
  const second = await loadStock(selection, signal, next);
  if (signal.aborted) return second;
  if (second.kind === "unavailable") return answer(first.data, named, "failed");
  if (second.kind !== "loaded") return second;
  remember(next);
  return answer(second.data, named, cut);
}
/** Finished bottles this answer's own account no longer names, or never did, are left out. */
function answer(data: StockWorkspace, named: (data: StockWorkspace) => string[], finishedUnread?: FinishedUnread): StockLoad {
  const names = new Set(named(data));
  return { kind: "loaded", data: { ...data, bottles: data.bottles.filter(row => row.bottle.status !== "closed" || names.has(row.bottle.bottleId)) },
    ...(finishedUnread ? { finishedUnread } : {}) };
}
const replySchema = z.strictObject({ actorUserId: custodyId, scope: custodyScopeSchema,
  operationKey: custodyId, canonicalRequest: z.string(), receipt: z.unknown() });
/** `refused`: the server read the request and won't take it (400). It says nothing about an earlier try of the same request. */
export type TransportOutcome = { kind: "confirmed"; receipt: unknown }
  | { kind: "uncertain" | "blocked" } | { kind: "stale" | "conflict" | "refused"; code?: string };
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
      const kind = code.success ? refusalKind(code.data.code) : null;
      if (kind && code.success) return { kind, code: code.data.code };
    }
    if (response.status === 400 && z.object({ message: z.string() }).safeParse(body).success) return { kind: "refused" };
    const result = replySchema.safeParse(body);
    if (!response.ok || !result.success) return { kind: "uncertain" };
    if (result.data.actorUserId !== request.actorUserId || !sameScope(result.data.scope, request.scope)
      || result.data.operationKey !== request.operationKey || result.data.canonicalRequest !== canonicalPhysicalRequest(request)
      || !matchesPhysicalReceipt(request, result.data.receipt)) return { kind: "uncertain" };
    return { kind: "confirmed", receipt: result.data.receipt };
  } catch { return { kind: "uncertain" }; }
}
