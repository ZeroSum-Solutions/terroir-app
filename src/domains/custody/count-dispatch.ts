import {canonicalPhysicalRequest,physicalRequestSchema,type PhysicalRequest} from "./physical-request";
import {takeStockTurn} from "./stock-turn";
import {assertPhysicalSnapshot,assertPhysicalSnapshotToken,freezePhysicalValue,retainCountSnapshot,type PhysicalSnapshot,type RecoveryStorage} from "./physical-recovery";
export async function countRequestSha256(value:string):Promise<string>{const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));return [...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,"0")).join("");}
export type CountDispatch=Readonly<{request:PhysicalRequest;body:string;sha256:string;key:string;raw:string;snapshot:PhysicalSnapshot}>;
const minted=new WeakSet<object>();
export function assertCountDispatch(token:CountDispatch){if(!minted.has(token)||token.body!==canonicalPhysicalRequest(token.request)||token.snapshot.raw!==token.raw||token.snapshot.key!==token.key||token.snapshot.journal?.requestSha256!==token.sha256||token.snapshot.journal.canonicalRequest!==token.body||token.snapshot.journal.status!=="uncertain")throw new Error("count_dispatch_invalid");assertPhysicalSnapshotToken(token.snapshot);}
/** Another tab has the person's stock turn, or other work that this count meets has no answer yet. Nothing was kept or sent. */
export const COUNT_TURN_BUSY="count_turn_busy",COUNT_NOT_ADMITTED="count_not_admitted";
/**
 * Derive/hash first, then consume the original immutable expected journal once. Everything is looked at again in the
 * person's stock turn, where the request is kept: a new count plan or a batch is written in that turn too. `admit` is
 * asked only for a request that isn't kept yet; sending a kept one again asks for nothing new.
 */
export async function prepareCountDispatch(storage:RecoveryStorage|null,input:PhysicalRequest,expected:PhysicalSnapshot,guard:(request:PhysicalRequest)=>boolean,sha=countRequestSha256,admit:(request:PhysicalRequest)=>boolean=()=>true):Promise<CountDispatch>{
 assertPhysicalSnapshotToken(expected);const request=freezePhysicalValue(physicalRequestSchema.parse(input));if(request.action!=="begin_count"&&request.action!=="count")throw new Error("count_request_required");
 const body=canonicalPhysicalRequest(request);if(guard(request)!==true)throw new Error("count_dispatch_changed");const digest=await sha(body);if(guard(request)!==true)throw new Error("count_dispatch_changed");
 const turn=await takeStockTurn(request.actorUserId,request.scope);let snapshot:PhysicalSnapshot;
 try{
  if(turn.state==="busy")throw new Error(COUNT_TURN_BUSY);if(guard(request)!==true)throw new Error("count_dispatch_changed");
  if(expected.journal?.canonicalRequest!==body&&admit(request)!==true)throw new Error(COUNT_NOT_ADMITTED);
  snapshot=retainCountSnapshot(storage,expected,request,digest);
 }finally{turn.release();}
 if(snapshot.raw===null)throw new Error("count_dispatch_missing");
 const token=freezePhysicalValue({request,body,sha256:digest,key:snapshot.key,raw:snapshot.raw,snapshot});minted.add(token);return token;
}
export function countDispatchCurrent(storage:RecoveryStorage|null,token:CountDispatch,guard:()=>boolean):boolean{
 try{assertCountDispatch(token);if(guard()!==true)return false;assertPhysicalSnapshot(storage,token.snapshot);return true;}catch{return false;}
}
