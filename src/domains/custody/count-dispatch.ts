import {canonicalPhysicalRequest,physicalRequestSchema,type PhysicalRequest} from "./physical-request";
import {assertPhysicalSnapshot,assertPhysicalSnapshotToken,freezePhysicalValue,retainCountSnapshot,type PhysicalSnapshot,type RecoveryStorage} from "./physical-recovery";
export async function countRequestSha256(value:string):Promise<string>{const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));return [...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,"0")).join("");}
export type CountDispatch=Readonly<{request:PhysicalRequest;body:string;sha256:string;key:string;raw:string;snapshot:PhysicalSnapshot}>;
const minted=new WeakSet<object>();
export function assertCountDispatch(token:CountDispatch){if(!minted.has(token)||token.body!==canonicalPhysicalRequest(token.request)||token.snapshot.raw!==token.raw||token.snapshot.key!==token.key||token.snapshot.journal?.requestSha256!==token.sha256||token.snapshot.journal.canonicalRequest!==token.body||token.snapshot.journal.status!=="uncertain")throw new Error("count_dispatch_invalid");assertPhysicalSnapshotToken(token.snapshot);}
/** Derive/hash first, then consume the original immutable expected journal once. */
export async function prepareCountDispatch(storage:RecoveryStorage|null,input:PhysicalRequest,expected:PhysicalSnapshot,guard:(request:PhysicalRequest)=>boolean,sha=countRequestSha256):Promise<CountDispatch>{
 assertPhysicalSnapshotToken(expected);const request=freezePhysicalValue(physicalRequestSchema.parse(input));if(request.action!=="begin_count"&&request.action!=="count")throw new Error("count_request_required");
 const body=canonicalPhysicalRequest(request);if(guard(request)!==true)throw new Error("count_dispatch_changed");const digest=await sha(body);if(guard(request)!==true)throw new Error("count_dispatch_changed");
 const snapshot=retainCountSnapshot(storage,expected,request,digest);if(snapshot.raw===null)throw new Error("count_dispatch_missing");
 const token=freezePhysicalValue({request,body,sha256:digest,key:snapshot.key,raw:snapshot.raw,snapshot});minted.add(token);return token;
}
export function countDispatchCurrent(storage:RecoveryStorage|null,token:CountDispatch,guard:()=>boolean):boolean{
 try{assertCountDispatch(token);if(guard()!==true)return false;assertPhysicalSnapshot(storage,token.snapshot);return true;}catch{return false;}
}
