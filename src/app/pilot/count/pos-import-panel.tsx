"use client";
import { CONFIRM_WORD_INPUT,confirmWord } from "@/lib/pilot/confirm-word";
import { useWorkspaceAccess } from "../service/workspace-access";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import {useCallback,useEffect,useRef,useState} from "react";
import {ActionIsland} from "@/components/terroir-ui/action-island";
import {PressButton} from "@/components/terroir-ui/press-button";
import type {CustodyScope} from "@/domains/custody/contract";
import {makePosImportRequest,preparePosImport,type PreparedPosImport,type PosImportCatalog} from "@/domains/pilot/pos/import-contract";
import {previewPosCsv,POS_CSV_HEADER,POS_CSV_MAX_BYTES} from "@/domains/pilot/pos/import-csv";
import {reviewedPosImportRows} from "@/domains/pilot/pos/import-review";
import {readVerifiedPosImportSnapshot,assertPosImportSnapshot,assertPendingPosImport,savePosImportDraftSnapshot,beginPosImportSnapshot,settlePosImportSnapshot,clearPosImportSnapshot,posImportKey,type PosImportRecovery,type PosImportDraft,type PosImportSnapshot} from "@/domains/pilot/pos/import-recovery";
import {loadPosImportCatalog,submitPreparedPosImport} from "./pos-import-api";
import {PosImportReview,POS_IMPORT_INPUT} from "./pos-import-review";
import {PosKeptSend} from "./pos-held-edit";
import {useImportClock} from "./use-import-clock";
type Props={actorUserId:string;scope:CustodyScope;/** Only an unfinished send, with no way to start another. */recoveryOnly?:boolean;onConfirmed:()=>void};
export function PosImportPanel(props:Props){const[dirty,setDirty]=useState(false);return <ActionIsland label="Import sales evidence" title="Review a synthetic CSV batch" dirty={dirty} blockedMessage="Resolve the retained batch or recovery storage before closing."><PosImportWorkspace {...props} onDirty={setDirty}/></ActionIsland>;}
function PosImportWorkspace({actorUserId,scope,onConfirmed,recoveryOnly,onDirty}:Props&{onDirty:(dirty:boolean)=>void}){
 const accessCurrent=useWorkspaceAccess();
 const now=useImportClock();
 const {actorId,tenantId,venueId}=scope;
 const key=`${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`;
 const[loaded,setLoaded]=useState<{key:string;value:PosImportRecovery;catalog:PosImportCatalog}|null>(null),[unavailable,setUnavailable]=useState(false),[notice,setNotice]=useState(""),[blocked,setBlocked]=useState(false),[busy,setBusy]=useState(false),[fileReading,setFileReading]=useState(false),[fileName,setFileName]=useState("synthetic-sales.csv"),[sourceText,setSourceText]=useState(""),[reviewed,setReviewed]=useState(false),[word,setWord]=useState(""),[readRevision,setReadRevision]=useState(0);
 // The last review read stays known while a reload has failed, so a batch that isn’t confirmed is still guarded.
 const last=loaded?.key===key?loaded:null,current=unavailable?null:last,unconfirmed=last?.value.journal?.status==="uncertain",stateRef=useRef<PosImportRecovery|null>(null),snapshotRef=useRef<PosImportSnapshot|null>(null),generation=useRef(0),busyRef=useRef(false),fileReadRef=useRef(false);
 const invalidate=useCallback(()=>{generation.current++;},[]);
 useEffect(()=>{const epoch=++generation.current,controller=new AbortController(),retainedScope={actorId,tenantId,venueId};void Promise.resolve().then(()=>loadPosImportCatalog(actorUserId,retainedScope,controller.signal)).then(async catalog=>{
  if(epoch!==generation.current)return;try{const snapshot=await readVerifiedPosImportSnapshot(actorUserId,retainedScope);if(epoch!==generation.current)return;assertPosImportSnapshot(snapshot);const value=snapshot.value;snapshotRef.current=snapshot;stateRef.current=value;busyRef.current=false;fileReadRef.current=false;setFileReading(false);setBusy(false);setUnavailable(false);setLoaded({key,value,catalog});setFileName(value.draft.fileName||"synthetic-sales.csv");setSourceText(value.draft.content);setReviewed(false);setWord("");setBlocked(false);setNotice("");}catch{if(epoch!==generation.current)return;setBlocked(true);setNotice("Import recovery storage is unavailable or corrupt. No batch can be sent.");}
 }).catch(()=>{if(epoch===generation.current){setUnavailable(true);stateRef.current=null;snapshotRef.current=null;setNotice("Import access or approved package choices are unavailable.");}});return()=>{invalidate();controller.abort();};},[actorUserId,actorId,tenantId,venueId,key,readRevision,invalidate]);
 useEffect(()=>{const changed=(event:Event)=>{if(isPilotVisibilityCheck(event)){generation.current++;setReviewed(false);setWord("");busyRef.current=false;setBusy(false);fileReadRef.current=false;setFileReading(false);return;}generation.current++;stateRef.current=null;snapshotRef.current=null;setLoaded(null);setReviewed(false);setWord("");setReadRevision(v=>v+1);};window.addEventListener("terroir:session-changed",changed);return()=>window.removeEventListener("terroir:session-changed",changed);},[]);
 // A refresh elsewhere on the page ends the access a send started with, so its reply is never taken. The kept send can be sent again.
 useEffect(()=>{if(!busyRef.current&&!fileReadRef.current||!accessCurrent())return;generation.current++;fileReadRef.current=false;setFileReading(false);if(!busyRef.current)return;busyRef.current=false;setBusy(false);setReadRevision(v=>v+1);},[accessCurrent]);
 const unretained=!!current&&(sourceText!==current.value.draft.content||fileName!==(current.value.draft.fileName||"synthetic-sales.csv"));
 useEffect(()=>{const dirty=blocked||busy||fileReading||unretained||unconfirmed;onDirty(!!dirty);const guard=(event:Event)=>{if(dirty)event.preventDefault();};const unload=(event:BeforeUnloadEvent)=>{if(dirty){event.preventDefault();event.returnValue="";}};window.addEventListener("terroir:workspace-navigation",guard);window.addEventListener("beforeunload",unload);return()=>{window.removeEventListener("terroir:workspace-navigation",guard);window.removeEventListener("beforeunload",unload);};},[blocked,busy,fileReading,unretained,unconfirmed,onDirty]);
 function restore(snapshot:PosImportSnapshot){try{if(snapshot.key!==posImportKey(actorUserId,scope))throw new Error("scope_changed");assertPosImportSnapshot(snapshot);snapshotRef.current=snapshot;stateRef.current=snapshot.value;setLoaded(old=>old?.key===key?{...old,value:snapshot.value}:old);return true;}catch{setBlocked(true);setNotice("The retained review changed or storage refused the edit. Reload recovery before sending.");return false;}}
 function saveDraft(draft:PosImportDraft){if(!accessCurrent())return false;const expected=snapshotRef.current;if(!expected||busyRef.current)return false;const next=savePosImportDraftSnapshot(expected,draft);if(!next||!restore(next)){setBlocked(true);setNotice("The retained review changed or storage refused the edit. Reload recovery before sending.");return false;}setReviewed(false);setWord("");return true;}
 function parseSource(){if(!accessCurrent())return;if(!current||busyRef.current||fileReadRef.current||current.value.journal)return;const preview=previewPosCsv(sourceText);if(preview.issues.length){setNotice(preview.issues.join(" "));return;}if(!saveDraft({fileName,content:sourceText,reviews:preview.rows.map(row=>({ordinal:row.ordinal,disposition:"unreviewed",packageId:null,quantityMl:"",reason:""}))}))return;setNotice(preview.rows.some(r=>r.issues.length)?"Every row remains visible. Correct invalid source rows before committing.":"Source retained. Review every row; none has been sent.");}
 async function chooseFile(file:File|undefined){if(!accessCurrent())return;
  if(!file||busyRef.current||fileReadRef.current||current?.value.journal)return;const epoch=generation.current;
  setReviewed(false);setWord("");if(file.size>POS_CSV_MAX_BYTES){setNotice("CSV exceeds 1 MiB.");return;}
  fileReadRef.current=true;setFileReading(true);
  try{const text=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer());if(!accessCurrent()||epoch!==generation.current)return;setSourceText(text);setFileName(file.name);setNotice("File selected. Parse and retain it to start a row review.");}
  catch{if(accessCurrent()&&epoch===generation.current)setNotice("Use a valid UTF-8 synthetic CSV file.");}
  finally{if(accessCurrent()&&epoch===generation.current){fileReadRef.current=false;setFileReading(false);}}
 }
 async function send(){if(!accessCurrent())return;const originalSnapshot=snapshotRef.current;if(!originalSnapshot||!current||blocked||busyRef.current||fileReadRef.current)return;const before=originalSnapshot.value,epoch=generation.current;busyRef.current=true;setBusy(true);setNotice("");
  try{
   let prepared:PreparedPosImport,pendingSnapshot:PosImportSnapshot;
   if(before.journal?.status==="uncertain"){
    try{prepared=await preparePosImport(before.journal.request);if(prepared.requestSha256!==before.journal.requestSha256)throw new Error("digest_changed");}
    catch{if(accessCurrent()&&epoch===generation.current){setBlocked(true);setNotice("The retained batch digest is invalid or its snapshot changed. Recovery is preserved; no batch can be sent.");}return;}
    if(!accessCurrent()||epoch!==generation.current)return;pendingSnapshot=originalSnapshot;
   }else{
    if(before.journal||!reviewed||word!=="IMPORT"||sourceText!==before.draft.content||fileName!==before.draft.fileName)return;
    const rows=reviewedPosImportRows(before.draft,current.catalog.packages.map(p=>p.packageId));
    const request=await makePosImportRequest(actorUserId,scope,crypto.randomUUID(),before.draft.fileName,before.draft.content,rows);
    prepared=await preparePosImport(request);if(!accessCurrent()||epoch!==generation.current)return;
    const begun=beginPosImportSnapshot(originalSnapshot,prepared);
    if(!begun||!restore(begun)){setBlocked(true);setNotice("The reviewed source or retained snapshot changed. Reload recovery before sending.");return;}pendingSnapshot=begun;
   }
   // Outgoing request stays the original prepared object; never adopt a request
   // from write readback or from a newly captured competing journal.
   setReviewed(false);setWord("");const outcome=await submitPreparedPosImport(prepared,(body,digest)=>{
    if(!accessCurrent()||epoch!==generation.current||snapshotRef.current!==pendingSnapshot||pendingSnapshot.key!==posImportKey(actorUserId,scope))return false;
    try{assertPendingPosImport(pendingSnapshot,prepared,body,digest);return true;}catch{return false;}
   });
   if(outcome.status==="blocked"){if(accessCurrent()&&epoch===generation.current){setBlocked(true);setNotice("The retained batch digest is invalid or its snapshot changed. Recovery is preserved; no batch was sent.");}return;}
   if(!accessCurrent()||epoch!==generation.current)return;const next=settlePosImportSnapshot(pendingSnapshot,prepared,outcome);
   if(!next||!restore(next)){setBlocked(true);setNotice("The response could not advance its exact retained snapshot. Restore recovery before continuing.");return;}if(next.value.journal?.status==="confirmed")onConfirmed();
  }catch{if(accessCurrent()&&epoch===generation.current){setBlocked(true);setNotice("The reviewed source or retained snapshot changed. Recovery is preserved; reload before sending.");}}
  finally{if(accessCurrent()&&epoch===generation.current){busyRef.current=false;setBusy(false);}}
 }

 if(!current)return <div className="space-y-sm"><p role="status">{notice||"Loading fresh import authority and approved package choices…"}</p><PressButton onClick={()=>{setBlocked(false);setReadRevision(v=>v+1);}}>Retry import access and recovery</PressButton><PosKeptSend show={unconfirmed}/></div>;
 const {value}=current;let rowsReady=false;try{reviewedPosImportRows(value.draft,current.catalog.packages.map(p=>p.packageId),now);rowsReady=true;}catch{/* Incomplete review stays unsent. */}
 const pending=value.journal?.status==="uncertain",locked=busy||fileReading||blocked||!!value.journal,preview=previewPosCsv(value.draft.content),parsed=value.draft.content.length>0,unparsed=sourceText!==value.draft.content||fileName!==value.draft.fileName;
 return <div className="min-w-0 space-y-md">
  <p className="text-control">Synthetic CSV v1 only. No Toast compatibility or live connector. Importing sale, void or refund evidence creates no physical stock effect.</p>
  <p className="text-control text-grey">Choose or paste → parse → review every row → retain and commit one atomic batch → receipt. Opaque revisions remain history; this import does not choose a latest revision.</p>
  {notice&&<p role="status" className="text-control">{notice}</p>}{blocked&&<PressButton disabled={busy} onClick={()=>{setUnavailable(true);setReadRevision(v=>v+1);}}>Reload import recovery</PressButton>}
  {value.journal&&<section className="break-words rounded-card border border-rule p-sm" aria-label="Retained import outcome"><h4 className="font-serif text-subheading">{pending?"Batch confirmation uncertain":value.journal.status==="confirmed"?"Batch confirmed":"Batch rejected"}</h4><p className="mt-xs text-control">{value.journal.request.command.fileName} · {value.journal.request.command.rows.length} reviewed rows · stock effect none</p><p className="mt-xs font-mono text-control">Source SHA-256 {value.journal.request.command.contentSha256}</p><p className="mt-xs font-mono text-control">Exact request SHA-256 {value.journal.requestSha256}</p>{value.journal.receipt?<div className="mt-sm space-y-xs text-control"><p>Batch {value.journal.receipt.batchId}{value.journal.receipt.replayed?" · exact batch replay confirmed":""}</p>{value.journal.receipt.rows.map(row=><p key={row.ordinal}>Row {row.ordinal}: {row.disposition}{row.observationId?` · observation ${row.observationId}`:" · no observation"}</p>)}</div>:<p className="mt-xs text-control">No complete batch receipt is confirmed. No partial progress is assumed.</p>}{pending?<PressButton className="mt-sm" disabled={busy||blocked} onClick={()=>void send()}>Retry exact retained batch</PressButton>:<PressButton className="mt-sm" disabled={busy||blocked} onClick={()=>{if(!accessCurrent())return;const expected=snapshotRef.current,next=expected?clearPosImportSnapshot(expected):null;if(!next){setBlocked(true);setNotice("The retained outcome changed. Reload recovery.");return;}if(!restore(next))return;setSourceText(next.value.draft.content);setFileName(next.value.draft.fileName||"synthetic-sales.csv");setReviewed(false);setWord("");}}>{value.journal.status==="confirmed"?"Start another file review":"Review rejected batch"}</PressButton>}</section>}
 {!recoveryOnly&&<>
  <label className="block text-control">Synthetic CSV file<input aria-label="Synthetic CSV file" className={POS_IMPORT_INPUT} type="file" accept=".csv,text/csv" disabled={locked} onChange={e=>void chooseFile(e.target.files?.[0])}/></label>
  <label className="block text-control">Import file name<input aria-label="Import file name" className={POS_IMPORT_INPUT} maxLength={200} value={fileName} disabled={locked} onChange={e=>{setFileName(e.target.value);setReviewed(false);setWord("");}}/></label>
  <label className="block text-control">Synthetic CSV content<textarea aria-label="Synthetic CSV content" className={`${POS_IMPORT_INPUT} min-h-36 font-mono`} maxLength={POS_CSV_MAX_BYTES} value={sourceText} disabled={locked} onChange={e=>{setSourceText(e.target.value);setReviewed(false);setWord("");}}/></label>
  <details><summary className="flex min-h-11 cursor-pointer items-center focus-ring">Synthetic CSV v1 format</summary><div className="space-y-xs break-words text-control"><p>ASCII, LF records, no quoting, embedded commas, BOM or control characters. One header and 1–1000 data rows; maximum 1 MiB.</p><p className="font-mono">{POS_CSV_HEADER}</p><p>Use UTC whole-second timestamps. Source quantity is 1–1000000; unit is a lowercase source label. Each accepted row needs manual exact-package and whole-ml review. Reasons use 1–200 printable ASCII characters.</p><p>Only owned synthetic fixtures are admitted. Parsing a replacement source resets this unsent row review.</p></div></details>
  <PressButton disabled={locked||!sourceText} onClick={parseSource}>Parse and retain file review</PressButton>
  {parsed&&<><p role="status" className="text-control">{preview.rows.length} source rows · {value.draft.reviews.filter(r=>r.disposition!=="unreviewed").length} dispositions chosen · no batch sent until confirmation</p>{unparsed&&<p className="text-control text-risk-ink">Source edits are not parsed. Retain a new file review before committing.</p>}<PosImportReview now={now} preview={preview} draft={value.draft} packages={current.catalog.packages} locked={locked} onChange={(ordinal,patch)=>{const draft=stateRef.current?.draft;if(draft)saveDraft({...draft,reviews:draft.reviews.map(row=>row.ordinal===ordinal?{...row,...patch}:row)});}}/><label className="flex min-h-11 items-start gap-sm text-control"><input className="mt-xs size-5 shrink-0" type="checkbox" aria-label="I reviewed every import row" checked={reviewed} disabled={locked||unparsed} onChange={e=>setReviewed(e.target.checked)}/><span>I reviewed every disposition, exact package and commercial ml. I own this synthetic fixture. One batch commits all reviewed rows or none; stock effect is none.</span></label><label className="block text-control">Type IMPORT to confirm<input aria-label="Type IMPORT to confirm" {...CONFIRM_WORD_INPUT} className={POS_IMPORT_INPUT} maxLength={6} value={word} disabled={locked||unparsed} onChange={e=>setWord(confirmWord(e.target.value))}/></label><PressButton disabled={locked||unparsed||!rowsReady||!reviewed||word!=="IMPORT"} onClick={()=>void send()}>Retain and commit reviewed batch</PressButton></>}
 </>}
 </div>;
}
