import { z } from "zod";
import { canonicalCollectionRequest, collectionRequestSchema, matchesCollectionReceipt, type CollectionRequest } from "./contract";
export type CollectionStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const journalSchema = z.strictObject({ version: z.literal(1), request: collectionRequestSchema, canonicalRequest: z.string(), status: z.enum(["prepared", "uncertain", "rejected", "confirmed"]), receipt: z.unknown().optional() }).refine(j => j.canonicalRequest === canonicalCollectionRequest(j.request) && (j.status !== "confirmed" || matchesCollectionReceipt(j.request, j.receipt)));
export type CollectionJournal = z.infer<typeof journalSchema>;
export function collectionStorageKey(actorUserId: string, tenantId: string, actorId: string) { return `terroir:collection:v1:${actorUserId}:${tenantId}:${actorId}`; }
export function readCollectionJournal(storage: CollectionStorage, request: Pick<CollectionRequest, "actorUserId" | "scope">): CollectionJournal | null {
    const raw = storage.getItem(collectionStorageKey(request.actorUserId, request.scope.tenantId, request.scope.actorId));
    if (!raw)
        return null;
    const j = journalSchema.parse(JSON.parse(raw));
    if (j.request.actorUserId !== request.actorUserId || j.request.scope.tenantId !== request.scope.tenantId || j.request.scope.actorId !== request.scope.actorId)
        throw new Error("collection_journal_scope_mismatch");
    return j;
}
function writeCollectionJournal(storage: CollectionStorage, value: CollectionJournal) {
    const j = journalSchema.parse(value);
    const key = collectionStorageKey(j.request.actorUserId, j.request.scope.tenantId, j.request.scope.actorId);
    const raw = JSON.stringify(j);
    storage.setItem(key, raw);
    if (storage.getItem(key) !== raw)
        throw new Error("collection_storage_readback_failed");
    return readCollectionJournal(storage, j.request)!;
}
function terminal(j:CollectionJournal){return j.status==="confirmed"||j.status==="rejected";}
function sameJournal(a:CollectionJournal|null,b:CollectionJournal|null){return a===null&&b===null||!!a&&!!b&&a.canonicalRequest===b.canonicalRequest&&a.status===b.status&&JSON.stringify(a.receipt)===JSON.stringify(b.receipt);}
/** A stale writer may settle its own attempt, but may never replace a newer attempt or terminal receipt. */
export function saveCollectionJournal(storage:CollectionStorage,value:CollectionJournal){
 const j=journalSchema.parse(value);const current=readCollectionJournal(storage,j.request);
 if(!current)throw new Error("collection_operation_missing");
 if(current.canonicalRequest!==j.canonicalRequest)throw new Error("unresolved_collection_operation");
 if(terminal(current))return current;
 return writeCollectionJournal(storage,j);
}
export function beginCollectionOperation(storage:CollectionStorage,request:CollectionRequest,expectedJournal:CollectionJournal|null){
 const parsed=collectionRequestSchema.parse(request);const canonical=canonicalCollectionRequest(parsed);const current=readCollectionJournal(storage,parsed);
 // Another window already finished this exact operation: take its outcome instead of calling the journal changed.
 if(current&&terminal(current)&&current.canonicalRequest===canonical)return current;
 // A different operation another window finished is history, not a conflict, unless this window still waits on an unfinished one.
 const history=!!current&&terminal(current)&&(!expectedJournal||terminal(expectedJournal));
 if(!history&&!sameJournal(current,expectedJournal))throw new Error("collection_journal_changed");
 if(current?.canonicalRequest===canonical){if(terminal(current))return current;return writeCollectionJournal(storage,{...current,status:"prepared"});}
 if(current&&!terminal(current))throw new Error("unresolved_collection_operation");
 if(current?.request.operationKey===parsed.operationKey)throw new Error("collection_operation_collision");
 return writeCollectionJournal(storage,{version:1,request:parsed,canonicalRequest:canonical,status:"prepared"});
}
export function advanceCollectionOutcome(storage:CollectionStorage,request:CollectionRequest,outcome:{status:"uncertain"|"rejected"|"confirmed";receipt?:unknown}){
 const current=readCollectionJournal(storage,request);
 if(!current||current.canonicalRequest!==canonicalCollectionRequest(request))throw new Error("collection_journal_changed");
 if(terminal(current))return current;
 return writeCollectionJournal(storage,{...current,status:outcome.status,...(outcome.status==="confirmed"?{receipt:outcome.receipt}:{})});
}
export function clearCollectionRejected(storage:CollectionStorage,expectedJournal:CollectionJournal){
 const current=readCollectionJournal(storage,expectedJournal.request);
 if(!current||current.status!=="rejected"||!sameJournal(current,expectedJournal))throw new Error("collection_journal_changed");
 const key=collectionStorageKey(current.request.actorUserId,current.request.scope.tenantId,current.request.scope.actorId);
 storage.removeItem(key);if(storage.getItem(key)!==null)throw new Error("collection_storage_readback_failed");
}
