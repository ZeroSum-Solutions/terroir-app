import {describe,it,expect,vi,afterEach} from "vitest";
import {readVerifiedPosImportSnapshot,capturePosImportSnapshot,assertPosImportSnapshot,assertPendingPosImport,savePosImportDraftSnapshot,beginPosImportSnapshot,settlePosImportSnapshot,clearPosImportSnapshot,type PosImportSnapshot} from "./import-recovery";
import {preparePosImport,assertPreparedPosImport} from "./import-contract";
afterEach(()=>vi.restoreAllMocks());
import {readPosImportRecovery,readVerifiedPosImportRecovery,savePosImportDraft,beginPosImport,settlePosImport,clearPosImport,posImportKey,type PosImportDraft} from "./import-recovery";
import {importRequest,importReceipt,importAck,actorUserId,scope,id} from "./import.fixtures.test-helper";
function storage(){const entries=new Map<string,string>();return {getItem:(key:string)=>entries.get(key)??null,setItem:(key:string,value:string)=>{entries.set(key,value);},removeItem:(key:string)=>{entries.delete(key);}};}
async function reviewed(){const request=await importRequest(),store=storage(),empty=readPosImportRecovery(actorUserId,scope,store);const draft:PosImportDraft={fileName:request.command.fileName,content:request.command.content,reviews:request.command.rows.map(row=>({ordinal:row.ordinal,disposition:row.disposition,reason:row.reason,packageId:row.packageId,quantityMl:row.quantityMl===null?"":String(row.quantityMl)}))};const saved=savePosImportDraft(empty,draft,store)!;return {request,store,saved,draft};}
describe("retained atomic import review",()=>{
 it("recomputes the canonical retained digest and preserves mismatched evidence",async()=>{
  const{request,store,saved}=await reviewed();const begun=(await beginPosImport(saved,request,(await importAck(request)).requestSha256,store))!;
  expect(await readVerifiedPosImportRecovery(actorUserId,scope,store)).toEqual(begun);
  const tampered={...begun,journal:{...begun.journal!,request:{...request,command:{...request.command,fileName:"changed.csv"}}}};
  const bytes=JSON.stringify(tampered);store.setItem(posImportKey(actorUserId,scope),bytes);
  await expect(readVerifiedPosImportRecovery(actorUserId,scope,store)).rejects.toThrow("pos_import_recovery_digest_mismatch");
  expect(store.getItem(posImportKey(actorUserId,scope))).toBe(bytes);
 });
 it("restores partial row review without sending and binds exact reviewed request before uncertainty",async()=>{const{request,store,saved}=await reviewed();expect(readPosImportRecovery(actorUserId,scope,store)).toEqual(saved);const begun=(await beginPosImport(saved,request,(await importAck(request)).requestSha256,store))!;expect(begun.journal?.status).toBe("uncertain");expect(readPosImportRecovery(actorUserId,scope,store).journal?.request).toEqual(request);expect(savePosImportDraft(begun,{...begun.draft,fileName:"replacement.csv"},store)).toBeNull();expect(clearPosImport(begun,store)).toBeNull();});
 it("refuses stale tabs, changed reviewed rows and storage failures without erasing pending evidence",async()=>{const{request,store,saved,draft}=await reviewed();const changed=savePosImportDraft(saved,{...draft,reviews:draft.reviews.map(row=>row.ordinal===1?{...row,reason:"Re-review"}:row)},store)!;expect(await beginPosImport(saved,request,(await importAck(request)).requestSha256,store)).toBeNull();expect(await beginPosImport(changed,request,(await importAck(request)).requestSha256,store)).toBeNull();const failing={getItem:store.getItem,setItem:()=>{throw new Error("quota");}};expect(savePosImportDraft(changed,draft,failing)).toBeNull();expect(readPosImportRecovery(actorUserId,scope,store)).toEqual(changed);});
 it("settles only the exact original batch and does not overwrite newer review after a late acknowledgement",async()=>{const{request,store,saved}=await reviewed();await beginPosImport(saved,request,(await importAck(request)).requestSha256,store);expect(await settlePosImport({...request,operationKey:id(799)},{status:"confirmed",receipt:importReceipt(request),requestSha256:(await importAck(request)).requestSha256},store)).toBeNull();expect(await settlePosImport(request,{status:"confirmed",receipt:importReceipt(request),requestSha256:"0".repeat(64)},store)).toBeNull();const confirmed=(await settlePosImport(request,{status:"confirmed",receipt:{...importReceipt(request),replayed:true},requestSha256:(await importAck(request)).requestSha256},store))!;expect(confirmed.journal?.acknowledgementSha256).toBe(confirmed.journal?.requestSha256);const empty=clearPosImport(confirmed,store)!;const newer=savePosImportDraft(empty,{...saved.draft,fileName:"Newer review.csv"},store)!;expect(await settlePosImport(request,{status:"confirmed",receipt:importReceipt(request),requestSha256:(await importAck(request)).requestSha256},store)).toBeNull();expect(readPosImportRecovery(actorUserId,scope,store)).toEqual(newer);});
 it("isolates account/venue recovery and fails closed for corrupt or forged confirmed data",async()=>{const{request,store,saved}=await reviewed();expect(readPosImportRecovery(id(99),scope,store).draft.content).toBe("");store.setItem(posImportKey(actorUserId,scope),"corrupt");expect(()=>readPosImportRecovery(actorUserId,scope,store)).toThrow();store.setItem(posImportKey(actorUserId,scope),JSON.stringify({...saved,journal:{request,status:"confirmed",receipt:{...importReceipt(request),reviewSha256:"0".repeat(64)}}}));expect(()=>readPosImportRecovery(actorUserId,scope,store)).toThrow();});
});

describe("C4 exact raw snapshot through deferred recovery digest",()=>{
 it.each(["valid state","formatting only","corrupt","removed","read failure"] as const)("refuses %s changed while SHA is held, preserving the competing bytes",async mode=>{
  const {request,store,saved}=await reviewed();await beginPosImport(saved,request,(await importAck(request)).requestSha256,store);
  const key=posImportKey(actorUserId,scope),raw=store.getItem(key)!,original=crypto.subtle.digest.bind(crypto.subtle);
  let release!:()=>void,entered!:()=>void;const held=new Promise<void>(resolve=>{entered=resolve;});let fail=false;
  const target={getItem:(key:string)=>{if(fail)throw new Error("read refused");return store.getItem(key);},setItem:store.setItem};
  vi.spyOn(crypto.subtle,"digest").mockImplementation((algorithm,data)=>{entered();return new Promise<ArrayBuffer>((resolve,reject)=>{release=()=>{void original(algorithm,data).then(resolve,reject);};});});
  const pending=readVerifiedPosImportSnapshot(actorUserId,scope,target);const rejected=expect(pending).rejects.toThrow();await held;
  const changed=mode==="valid state"?JSON.stringify({...JSON.parse(raw),journal:{...JSON.parse(raw).journal,status:"rejected"}}):mode==="formatting only"?JSON.stringify(JSON.parse(raw),null,2):mode==="corrupt"?"{corrupt":null;
  if(mode==="read failure")fail=true;else if(changed===null)store.removeItem(key);else store.setItem(key,changed);
  release();await rejected;if(mode==="read failure")expect(store.getItem(key)).toBe(raw);else expect(store.getItem(key)).toBe(changed);
 });
 it("freezes nested request data, preserves absent distinctly from corrupt empty and binds settlement to exact bytes",async()=>{
  const {request,store,saved}=await reviewed();const digest=(await importAck(request)).requestSha256;await beginPosImport(saved,request,digest,store);
  const snapshot=await readVerifiedPosImportSnapshot(actorUserId,scope,store),prepared=await preparePosImport(request);expect(Object.isFrozen(snapshot)).toBe(true);expect(Object.isFrozen(snapshot.value.journal!.request.command.rows[0])).toBe(true);
  assertPendingPosImport(snapshot,prepared,prepared.body,prepared.requestSha256,store);expect(()=>assertPendingPosImport(snapshot,prepared,prepared.body+" ",prepared.requestSha256,store)).toThrow();
  const raw=store.getItem(snapshot.key)!;store.setItem(snapshot.key,JSON.stringify(JSON.parse(raw),null,2));
  expect(settlePosImportSnapshot(snapshot,prepared,{status:"confirmed",receipt:importReceipt(request),requestSha256:digest},store)).toBeNull();expect(store.getItem(snapshot.key)).not.toBe(raw);
  const empty=storage(),absent=capturePosImportSnapshot(actorUserId,scope,empty);expect(absent.raw).toBeNull();empty.setItem(absent.key,"");expect(()=>assertPosImportSnapshot(absent,empty)).toThrow();expect(()=>capturePosImportSnapshot(actorUserId,scope,empty)).toThrow();
 });
});

// Arms only the next transition, after fixture construction, so ordinals identify
// the production consuming read and exact write readback rather than setup reads.
async function transitionCase(kind:"save"|"begin"|"settle"|"clear"){
 const {request,store,draft}=await reviewed(),prepared=await preparePosImport(request);
 let expected=capturePosImportSnapshot(actorUserId,scope,store);
 if(kind==="settle"||kind==="clear")expected=beginPosImportSnapshot(expected,prepared,store)!;
 if(kind==="clear")expected=settlePosImportSnapshot(expected,prepared,{status:"confirmed",receipt:importReceipt(request),requestSha256:prepared.requestSha256},store)!;
 const apply=(target:Parameters<typeof capturePosImportSnapshot>[2]):PosImportSnapshot|null=>{
  if(kind==="save")return savePosImportDraftSnapshot(expected,{...draft,fileName:"next-review.csv"},target);
  if(kind==="begin")return beginPosImportSnapshot(expected,prepared,target);
  if(kind==="settle")return settlePosImportSnapshot(expected,prepared,{status:"confirmed",receipt:importReceipt(request),requestSha256:prepared.requestSha256},target);
  return clearPosImportSnapshot(expected,target);
 };
 return {expected,store,apply};
}
async function competingBatch(){
 const request=await importRequest(),other={...request,operationKey:id(701),command:{...request.command,fileName:"other-tab.csv"}},prepared=await preparePosImport(other),store=storage();
 const initial=capturePosImportSnapshot(actorUserId,scope,store),draft={fileName:other.command.fileName,content:other.command.content,reviews:other.command.rows.map(row=>({ordinal:row.ordinal,disposition:row.disposition,reason:row.reason,packageId:row.packageId,quantityMl:row.quantityMl===null?"":String(row.quantityMl)}))};
 const saved=savePosImportDraftSnapshot(initial,draft,store)!;return beginPosImportSnapshot(saved,prepared,store)!.raw!;
}
const changes=["formatting","state","corrupt","removed","read failure"] as const;
function changedRaw(raw:string|null,mode:typeof changes[number]):string|null{
 if(mode==="corrupt")return "{corrupt";if(mode==="removed")return null;
 const value=JSON.parse(raw!);if(mode==="state")value.draft.fileName="competing-review.csv";return JSON.stringify(value,null,mode==="formatting"?2:undefined);
}
describe("C4 module-minted end-to-end transition tokens",()=>{
 for(const kind of ["save","begin","settle","clear"] as const){
  it.each(changes)(`${kind} refuses %s returned by its one consuming read`,async mode=>{
   const {expected,store,apply}=await transitionCase(kind),changed=changedRaw(expected.raw,mode);let reads=0,writes=0;
   const target={getItem:(key:string)=>{reads++;if(mode==="read failure")throw new Error("refused");if(changed===null)store.removeItem(key);else store.setItem(key,changed);return store.getItem(key);},setItem:(key:string,value:string)=>{writes++;store.setItem(key,value);}};
   expect(apply(target)).toBeNull();expect(reads).toBe(1);expect(writes).toBe(0);expect(store.getItem(expected.key)).toBe(mode==="read failure"?expected.raw:changed);
  });
  it.each(changes)(`${kind} refuses %s at its exact readback without later adoption`,async mode=>{
   const {expected,store,apply}=await transitionCase(kind);let reads=0,writes=0,changed:string|null=expected.raw,written="";
   const target={getItem:(key:string)=>{reads++;if(reads===2){if(mode==="read failure")throw new Error("refused");changed=changedRaw(store.getItem(key),mode);if(changed===null)store.removeItem(key);else store.setItem(key,changed);}return store.getItem(key);},setItem:(key:string,value:string)=>{writes++;written=value;store.setItem(key,value);}};
   expect(apply(target)).toBeNull();expect(reads).toBe(2);expect(writes).toBe(1);expect(store.getItem(expected.key)).toBe(mode==="read failure"?written:changed);
  });
  it(`${kind} returns its intended immutable token after readback A even if B is installed before return`,async()=>{
   const {expected,store,apply}=await transitionCase(kind),other=await competingBatch();let reads=0,writes=0,intended="";
   const target={getItem:(key:string)=>{reads++;const raw=store.getItem(key);if(reads===2)store.setItem(key,other);return raw;},setItem:(key:string,value:string)=>{writes++;intended=value;store.setItem(key,value);}};
   const result=apply(target)!;expect(result).not.toBeNull();expect(reads).toBe(2);expect(writes).toBe(1);expect(result.raw).toBe(intended);expect(result.value).toEqual(JSON.parse(intended));expect(result.raw).not.toBe(other);expect(Object.isFrozen(result.value.draft.reviews)).toBe(true);
   expect(store.getItem(expected.key)).toBe(other);expect(()=>assertPosImportSnapshot(result,store)).toThrow("pos_import_snapshot_changed");expect(store.getItem(expected.key)).toBe(other);
  });
  it(`${kind} advances unchanged storage with precisely one consuming read and one readback`,async()=>{
   const {expected,store,apply}=await transitionCase(kind),get=vi.fn(store.getItem),set=vi.fn(store.setItem),result=apply({getItem:get,setItem:set})!;
   expect(result).not.toBeNull();expect(get).toHaveBeenCalledTimes(2);expect(set).toHaveBeenCalledExactlyOnceWith(expected.key,result.raw);expect(store.getItem(expected.key)).toBe(result.raw);expect(Object.isFrozen(result)).toBe(true);
   if(kind==="clear"){expect(result.value.journal).toBeNull();expect(result.value.draft).toEqual({fileName:"",content:"",reviews:[]});}
  });
  it(`${kind} preserves original bytes on setItem refusal`,async()=>{
   const {expected,store,apply}=await transitionCase(kind);expect(apply({getItem:store.getItem,setItem:()=>{throw new Error("quota");}})).toBeNull();expect(store.getItem(expected.key)).toBe(expected.raw);
  });
 }
 it("accepts stable formatted bytes and rejects forged snapshot/prepared structures without reading storage",async()=>{
  const {request,store,saved}=await reviewed(),prepared=await preparePosImport(request),key=posImportKey(actorUserId,scope),raw=JSON.stringify(saved,null,2);store.setItem(key,raw);
  const formatted=capturePosImportSnapshot(actorUserId,scope,store);expect(formatted.raw).toBe(raw);const begun=beginPosImportSnapshot(formatted,prepared,store)!;expect(begun.value.journal?.request).toEqual(request);
  const get=vi.fn(store.getItem),target={getItem:get,setItem:store.setItem};expect(beginPosImportSnapshot({...formatted},prepared,target)).toBeNull();expect(get).not.toHaveBeenCalled();
  expect(()=>assertPreparedPosImport({...prepared})).toThrow("pos_import_prepared_required");expect(beginPosImportSnapshot(formatted,{...prepared},target)).toBeNull();expect(get).not.toHaveBeenCalled();
  expect(Object.isFrozen(prepared.request.command.rows[0])).toBe(true);expect(()=>{prepared.request.command.rows[0].reason="mutated";}).toThrow();expect(()=>{begun.value.scope.venueId=id(999);}).toThrow();
 });
});
