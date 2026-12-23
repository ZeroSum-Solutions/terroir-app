import { readPilotBytes, PilotBodyError } from "@/lib/pilot/request-body";
import { createClient } from "@/lib/supabase/server";
import type { ReceivingDb } from "./receiving-catalog";
import { resolvePersonalScope } from "@/lib/pilot/collection-scope";
import { NO_STORE, pilotJson } from "@/lib/pilot/scope-context";
import { canonicalCollectionRequest, collectionRequestSchema, matchesCollectionReceipt, type CollectionRequest } from "@/domains/pilot/collection/contract";
import { noteFailure } from "@/lib/observability/note-failure";
export async function collectionContext(request: Request) {
    const client: ReceivingDb = await createClient();
    const resolution = await resolvePersonalScope(request, client);
    return resolution.kind === "response" ? resolution : { ...resolution, client };
}
export function checkCollectionRequest(context: Extract<Awaited<ReturnType<typeof collectionContext>>, {
    kind: "resolved";
}>, value: unknown) {
    const parsed = collectionRequestSchema.safeParse(value);
    if (!parsed.success)
        return { kind: "response", response: pilotJson("Check your collection details.", 400) } as const;
    const r = parsed.data;
    if (r.actorUserId !== context.actorUserId || r.scope.actorId !== context.actorId || r.scope.tenantId !== context.context.tenantId)
        return { kind: "response", response: pilotJson("Return to the original collection account to retry.", 403) } as const;
    return { kind: "request", request: r } as const;
}
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;
export async function commitCollection(client: ReceivingDb, request: CollectionRequest) {
    // The ledger refuses control characters in an added bottle's reference. Say so for good, so a kept request can be discarded.
    // It accepts them in a wine's reference, so that request still goes through.
    if (request.command.kind === "add" && CONTROL_CHARACTER.test(request.command.sourceRef))
        return Response.json({ code: "operation_rejected", message: "Review this operation against its original details." }, { status: 409, headers: NO_STORE });
    const { data, error } = await client.rpc("pilot_commit_collection", { p_tenant_id: request.scope.tenantId, p_venue_id: null, p_operation_key: request.operationKey, p_command: request.command });
    if (error) {
        noteFailure(error);
        const denied = error.code === "42501";
        const rejected = ["22023", "PT409", "23505"].includes(error.code ?? "");
        return Response.json({ code: denied ? "permission_denied" : rejected ? "operation_rejected" : "confirmation_unavailable", message: denied ? "Collection access is not assigned." : rejected ? "Review this operation against its original details." : "Confirmation is unavailable. Retry the retained operation." }, { status: denied ? 403 : rejected ? 409 : 503, headers: NO_STORE });
    }
    if (!matchesCollectionReceipt(request, data)) {
        noteFailure(null, "RECEIPT_MISMATCH");
        return pilotJson("The operation could not be confirmed. Retain it for retry.", 503);
    }
    return Response.json({ actorUserId: request.actorUserId, scope: request.scope, operationKey: request.operationKey, canonicalRequest: canonicalCollectionRequest(request), receipt: data }, { headers: NO_STORE });
}
export class CollectionBodyTooLarge extends Error {
}
export async function collectionBody(request: Request, limit: number): Promise<Uint8Array> {
    const declared=request.headers.get("content-length");
    if(declared!==null&&(!/^[0-9]+$/.test(declared)||Number(declared)>limit))throw new CollectionBodyTooLarge();
    if(!request.body)return new Uint8Array();
    try{return await readPilotBytes(request,limit,30000);}catch(error){if(error instanceof PilotBodyError&&error.reason==="too_large")throw new CollectionBodyTooLarge();throw error;}
}
