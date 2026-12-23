import { z } from "zod";
import { custodyId, custodyScopeSchema, parseContract, sameScope } from "./contract";
import { canonicalPhysicalRequest, matchesPhysicalReceipt, physicalRequestSchema, type PhysicalRequest } from "./physical-request";

export type RecoveryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const journalSchema = z.strictObject({
  version: z.literal(1), request: physicalRequestSchema, canonicalRequest: z.string(),
  requestSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  status: z.enum(["prepared", "uncertain", "stale", "conflict", "confirmed"]), receipt: z.unknown().optional(),
  /** Service only: how often sending this request has begun. A new try changes the stored text, so an older try's answer no longer fits it. */
  attempt: z.number().int().min(1).optional(),
  /** Service only: when the latest try left, by this device's clock. */
  sentAt: z.number().int().nonnegative().optional(),
  /** Service only: the server won't take this request, but an earlier try has no answer, so it may still be recorded. */
  rejected: z.literal(true).optional(),
  /** Service only: a person let this entry go, and why it was safe to. Stored before anything of it is removed, so clearing can only be finished: it is never sent again. */
  clearing: z.enum(["refused", "absent", "recorded"]).optional(),
}).refine((journal) => journal.canonicalRequest === canonicalPhysicalRequest(journal.request)
  && (!journal.rejected || journal.status === "uncertain")
  && (!journal.clearing || (journal.clearing === "refused" ? journal.status === "stale" || journal.status === "conflict" : journal.rejected === true))
  && (journal.status !== "confirmed" || matchesPhysicalReceipt(journal.request, journal.receipt)));
export type PhysicalJournal = z.infer<typeof journalSchema>;
export type RecoveryResult = { ok: true; journal: PhysicalJournal | null } | { ok: false; reason: string };
export function physicalRecoveryKey(actorUserId: unknown, scope: unknown, channel: "service" | "count"): string {
  const actor = parseContract(custodyId, actorUserId);
  const context = parseContract(custodyScopeSchema, scope);
  return `terroir:physical:v1:${channel}:${actor}:${context.actorId}:${context.tenantId}:${context.venueId}`;
}
export type PhysicalSnapshot = Readonly<{key:string;raw:string|null;journal:PhysicalJournal|null;channel:"service"|"count"}>;
const mintedSnapshots=new WeakSet<object>();
export function freezePhysicalValue<T>(value:T):T {if(value!==null&&typeof value==="object"&&!Object.isFrozen(value)){for(const child of Object.values(value))freezePhysicalValue(child);Object.freeze(value);}return value;}
function mint(key:string,raw:string|null,journal:PhysicalJournal|null,channel:"service"|"count"):PhysicalSnapshot {const token=freezePhysicalValue({key,raw,journal,channel});mintedSnapshots.add(token);return token;}
export function assertPhysicalSnapshotToken(token:PhysicalSnapshot){if(!mintedSnapshots.has(token))throw new Error("snapshot_required");}
export function assertPhysicalSnapshot(storage:RecoveryStorage|null,token:PhysicalSnapshot){assertPhysicalSnapshotToken(token);if(!storage||storage.getItem(token.key)!==token.raw)throw new Error("journal_changed");}
/** Shared raw decoder; admission bounds bytes before invoking the existing validator. */
export function decodePhysicalJournal(raw:string|null,actorUserId:unknown,scope:unknown,channel:"service"|"count"):PhysicalJournal|null {
 const journal=raw===null?null:parseContract(journalSchema,JSON.parse(raw));
 if(journal&&(journal.request.actorUserId!==actorUserId||!sameScope(journal.request.scope,parseContract(custodyScopeSchema,scope))||(channel==="count")!==(journal.request.action==="begin_count"||journal.request.action==="count")))throw new Error("context_mismatch");return journal;
}
export function readPhysicalJournalSnapshot(storage: RecoveryStorage | null, actorUserId: unknown, scope: unknown, channel: "service" | "count"):PhysicalSnapshot {
 if(!storage)throw new Error("storage_unavailable");const key=physicalRecoveryKey(actorUserId,scope,channel),raw=storage.getItem(key);
 return mint(key,raw,decodePhysicalJournal(raw,actorUserId,scope,channel),channel);
}
export function readPhysicalJournal(storage:RecoveryStorage|null,actorUserId:unknown,scope:unknown,channel:"service"|"count"):RecoveryResult {
 try{return {ok:true,journal:readPhysicalJournalSnapshot(storage,actorUserId,scope,channel).journal};}catch(error){return {ok:false,reason:error instanceof Error&&["context_mismatch","storage_unavailable"].includes(error.message)?error.message:"storage_corrupt_or_unavailable"};}
}
/** Derive, validate, serialize and mint before the only consuming read. No adoption after readback. */
export function writePhysicalSnapshot(storage:RecoveryStorage|null,expected:PhysicalSnapshot,value:PhysicalJournal|null):PhysicalSnapshot {
 assertPhysicalSnapshotToken(expected);const journal=value===null?null:parseContract(journalSchema,value);
 if(journal&&(physicalRecoveryKey(journal.request.actorUserId,journal.request.scope,expected.channel)!==expected.key||(expected.channel==="count")!==(journal.request.action==="count"||journal.request.action==="begin_count")))throw new Error("context_mismatch");
 const raw=journal===null?null:JSON.stringify(journal),intended=mint(expected.key,raw,journal,expected.channel);
 assertPhysicalSnapshot(storage,expected);if(raw===null)storage!.removeItem(expected.key);else storage!.setItem(expected.key,raw);
 if(storage!.getItem(expected.key)!==raw)throw new Error("storage_readback_failed");return intended;
}
function terminal(journal:PhysicalJournal){return ["confirmed","stale","conflict"].includes(journal.status);}
function sameJournal(a:PhysicalJournal|null,b:PhysicalJournal|null){return a===null&&b===null||!!a&&!!b&&a.canonicalRequest===b.canonicalRequest&&a.status===b.status&&a.attempt===b.attempt&&a.sentAt===b.sentAt&&a.rejected===b.rejected&&a.clearing===b.clearing&&JSON.stringify(a.receipt)===JSON.stringify(b.receipt);}
function checkedRequest(expected:PhysicalSnapshot,value:unknown){assertPhysicalSnapshotToken(expected);const request=physicalRequestSchema.parse(value);if(physicalRecoveryKey(request.actorUserId,request.scope,expected.channel)!==expected.key)throw new Error("context_mismatch");return request;}
function canBegin(expected:PhysicalSnapshot,request:PhysicalRequest){const current=expected.journal,canonical=canonicalPhysicalRequest(request);if(current){if(current.request.operationKey===request.operationKey){if(current.canonicalRequest!==canonical)throw new Error("operation_collision");return;}if(current.status!=="confirmed")throw new Error("unresolved_operation");}}
export function freezePhysicalSnapshot(storage:RecoveryStorage|null,expected:PhysicalSnapshot,value:unknown):PhysicalSnapshot {
 const request=checkedRequest(expected,value);canBegin(expected,request);
 if(expected.journal?.request.operationKey===request.operationKey){assertPhysicalSnapshot(storage,expected);return expected;}
 return writePhysicalSnapshot(storage,expected,{version:1,request,canonicalRequest:canonicalPhysicalRequest(request),status:"prepared"});
}
/** One uncertainty+digest transition after async SHA; the original expected token is consumed directly. */
export function retainCountSnapshot(storage:RecoveryStorage|null,expected:PhysicalSnapshot,value:unknown,sha:string):PhysicalSnapshot {
 const request=checkedRequest(expected,value);if(expected.channel!=="count"||!/^[0-9a-f]{64}$/.test(sha))throw new Error("count_request_required");canBegin(expected,request);
 const current=expected.journal?.canonicalRequest===canonicalPhysicalRequest(request)?expected.journal:null;
 if(current&&terminal(current))throw new Error("count_dispatch_terminal");if(current?.requestSha256&&current.requestSha256!==sha)throw new Error("journal_digest_mismatch");
 return writePhysicalSnapshot(storage,expected,{version:1,request,canonicalRequest:canonicalPhysicalRequest(request),requestSha256:sha,status:"uncertain"});
}
export function settlePhysicalSnapshot(storage:RecoveryStorage|null,expected:PhysicalSnapshot,request:PhysicalRequest,status:"confirmed"|"uncertain"|"stale"|"conflict",receipt?:unknown):PhysicalSnapshot {
 checkedRequest(expected,request);if(!expected.journal)throw new Error("missing_operation");if(expected.journal.canonicalRequest!==canonicalPhysicalRequest(request))throw new Error("operation_collision");
 if(status==="confirmed"&&!matchesPhysicalReceipt(request,receipt))throw new Error("receipt_mismatch");
 if(terminal(expected.journal)){assertPhysicalSnapshot(storage,expected);return expected;}
 return writePhysicalSnapshot(storage,expected,{...expected.journal,status,...(status==="confirmed"?{receipt}:{})});
}
export function clearPhysicalSnapshot(storage:RecoveryStorage|null,expected:PhysicalSnapshot):PhysicalSnapshot {
 assertPhysicalSnapshotToken(expected);if(!expected.journal||!["stale","conflict"].includes(expected.journal.status))throw new Error("receipt_required");return writePhysicalSnapshot(storage,expected,null);
}
const recoveryReasons=new Set(["journal_changed","operation_collision","unresolved_operation","missing_operation","receipt_mismatch","receipt_required","context_mismatch","storage_unavailable","storage_readback_failed","journal_digest_mismatch","count_dispatch_terminal","count_request_required","snapshot_required"]);
function result(operation:()=>PhysicalSnapshot):RecoveryResult {try{return {ok:true,journal:operation().journal};}catch(error){const reason=error instanceof Error&&recoveryReasons.has(error.message)?error.message:"storage_unavailable";return {ok:false,reason};}}
/** Compatibility values wrap the token core; active hooks carry their existing tokens. */
export function freezePhysicalRequest(storage:RecoveryStorage|null,channel:"service"|"count",value:unknown,expectedJournal:PhysicalJournal|null):RecoveryResult {
 const parsed=physicalRequestSchema.safeParse(value);if(!parsed.success)return {ok:false,reason:"invalid_request"};
 return result(()=>{const current=readPhysicalJournalSnapshot(storage,parsed.data.actorUserId,parsed.data.scope,channel);if(!sameJournal(current.journal,expectedJournal))throw new Error("journal_changed");return freezePhysicalSnapshot(storage,current,parsed.data);});
}
export function retainPhysicalOutcome(storage:RecoveryStorage|null,channel:"service"|"count",request:PhysicalRequest,status:"uncertain"|"stale"|"conflict"):RecoveryResult {
 return result(()=>settlePhysicalSnapshot(storage,readPhysicalJournalSnapshot(storage,request.actorUserId,request.scope,channel),request,status));
}
export function confirmPhysicalRequest(storage:RecoveryStorage|null,channel:"service"|"count",request:PhysicalRequest,receipt:unknown):RecoveryResult {
 if(!matchesPhysicalReceipt(request,receipt))return {ok:false,reason:"receipt_mismatch"};return result(()=>settlePhysicalSnapshot(storage,readPhysicalJournalSnapshot(storage,request.actorUserId,request.scope,channel),request,"confirmed",receipt));
}
export function clearRejectedPhysicalRequest(storage:RecoveryStorage|null,channel:"service"|"count",actorUserId:unknown,scope:unknown,expectedJournal:PhysicalJournal):RecoveryResult {
 return result(()=>{const current=readPhysicalJournalSnapshot(storage,actorUserId,scope,channel);if(!sameJournal(current.journal,expectedJournal))throw new Error("journal_changed");return clearPhysicalSnapshot(storage,current);});
}
export function retainPhysicalDigest(storage:RecoveryStorage|null,channel:"count",request:PhysicalRequest,sha:string,expectedRaw:string|null):PhysicalSnapshot {
 const current=readPhysicalJournalSnapshot(storage,request.actorUserId,request.scope,channel);if(current.raw!==expectedRaw)throw new Error("journal_changed");return retainCountSnapshot(storage,current,request,sha);
}
