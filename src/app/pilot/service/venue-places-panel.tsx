"use client";
import {FeatureAccessBoundary} from "./feature-access";
import {loadVenuePlaces,VenuePlacesDeniedError} from "./venue-places-api";
import type {VenuePlacesWorkspace} from "@/domains/custody/venue-place-contract";
import {useCallback,useEffect,useLayoutEffect,useRef,useState} from "react";
import {PressButton} from "@/components/terroir-ui/press-button";
import {decodeVenuePlaceRecovery,readVenuePlaceRecovery,setAsideVenuePlace,venuePlaceRecoveryKey,venuePlaceStorage,venuePlaceDraftDirty,type VenuePlaceDraft} from "@/domains/custody/venue-place-recovery";
import {ActionIsland} from "@/components/terroir-ui/action-island";
import type {LocalServiceWork} from "@/domains/custody/workflow-admission";
import type {CustodyScope} from "@/domains/custody/contract";
import type {LocatedBottle} from "@/domains/custody/stock-read";
import {useVenuePlaces} from "./use-venue-places";
import {PlacesWorkspace,UnsavedText,type BottleChoice} from "./venue-places-workspace";
export {PlacesWorkspace};
type Props={actorUserId:string;scope:CustodyScope;selected:LocatedBottle|null;locked:boolean;lockedHint?:string;onCommitted:()=>void;onDirty?:(value:boolean)=>void;getServiceWork?:()=>LocalServiceWork}&BottleChoice;
// A null authority is the unread, collapsed state.
const placesGranted=(value:VenuePlacesWorkspace|null)=>value===null||value.permissions.managePlaces||value.permissions.placeSealed;
/** What a read that refused access stands for: a workspace that grants nothing. */
const noPlaceAccess=(actorUserId:string,scope:CustodyScope):VenuePlacesWorkspace=>({actorUserId,scope,permissions:{managePlaces:false,placeSealed:false},places:[]});
/** True when this device keeps a place change or draft that holds Service. An unreadable record holds nothing it can offer to move. */
function keepsPlaceWork(user:string,scope:CustodyScope){try{const s=readVenuePlaceRecovery(user,scope);return s.journal?.status==="uncertain"||venuePlaceDraftDirty(s.draft);}catch{return false;}}
/** The exact stored text, to tell whether another window changed it. */
function keptText(user:string,scope:CustodyScope){try{return venuePlaceStorage()?.getItem(venuePlaceRecoveryKey(user,scope))??null;}catch{return null;}}
/** Names the kept change, so what is set aside is what was on screen. */
function keptName(raw:string|null,user:string,scope:CustodyScope){try{const s=decodeVenuePlaceRecovery(raw,user,scope),c=s.journal?.request.command,create=c?c.kind==="create":s.draft.mode==="create",name=c?.kind==="create"?c.name:s.draft.name,kind=c?.kind==="create"?c.placeKind:s.draft.placeKind;return create?`New ${kind}${name?`: ${name}`:""}`:"Move of a sealed bottle";}catch{return null;}}
/** Shown after access is refused: text the device couldn’t save, and the way to let go of a kept change that can no longer be sent. Service stays held until both are gone. */
function DeniedKept({actorUserId,scope,onDirty,unsaved,onDiscard}:{actorUserId:string;scope:CustodyScope;onDirty?:(value:boolean)=>void;unsaved:VenuePlaceDraft|null;onDiscard:()=>void}){
 const[shown]=useState(()=>keptText(actorUserId,scope)),[open,setOpen]=useState(()=>keepsPlaceWork(actorUserId,scope)),[notice,setNotice]=useState(""),name=keptName(shown,actorUserId,scope);
 const set=()=>{const result=setAsideVenuePlace(actorUserId,scope,shown);
  // The newer change was never on screen here, so only a reload may offer it.
  if(result==="changed"&&keepsPlaceWork(actorUserId,scope)){setNotice("The place change was changed in another tab, so nothing was set aside. It is still kept; reload the page.");return;}
  if(!result){setNotice("This device couldn’t keep a copy, so nothing was set aside. The place change is still kept here.");return;}
  setNotice(result==="changed"?"The place change was already cleared in another tab.":"Set aside. A copy stays on this device, and it won’t be sent.");setOpen(false);if(!unsaved)onDirty?.(false);};
 const discard=()=>{onDiscard();if(!keepsPlaceWork(actorUserId,scope))onDirty?.(false);};
 return <>{unsaved&&<UnsavedText draft={unsaved} onDiscard={discard}/>}{open&&<><p>A place change is still kept on this device. It can’t be sent now. Setting it aside keeps a copy and lets you use Service again.</p>{name&&<p>{name}</p>}<PressButton onClick={set}>Set this place change aside</PressButton></>}{notice&&<p role="status">{notice}</p>}</>;
}
export function VenuePlacesPanel(props:Props){
 const{actorUserId,scope:{actorId,tenantId,venueId}}=props;
 // A collapsed panel makes no network read; the first open starts its own load.
 const opened=useRef(false),markOpened=useCallback(()=>{opened.current=true;return()=>{opened.current=false;};},[]),{onDirty}=props;
 const verify=useCallback((signal:AbortSignal)=>opened.current?loadVenuePlaces(actorUserId,{actorId,tenantId,venueId},signal).catch((error:unknown)=>{if(error instanceof VenuePlacesDeniedError)return noPlaceAccess(actorUserId,{actorId,tenantId,venueId});throw error;}):Promise.resolve(null),[actorUserId,actorId,tenantId,venueId]);
 // Text the device couldn’t save lives here, because an access check can take the workspace below off the page. It belongs to one person and venue.
 const key=`${actorUserId}:${actorId}:${tenantId}:${venueId}`,[held,setHeld]=useState<{key:string;draft:VenuePlaceDraft}|null>(null),unsaved=held?.key===key?held.draft:null,keep=useCallback((draft:VenuePlaceDraft|null)=>setHeld(draft&&{key,draft}),[setHeld,key]);
 // Nothing else has this text, so it holds the page also while the workspace, with its own guard, is gone.
 const holds=!!unsaved;useEffect(()=>{if(!holds)return;const guard=(event:Event)=>event.preventDefault(),unload=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue="";};window.addEventListener("terroir:workspace-navigation",guard);window.addEventListener("beforeunload",unload);return()=>{window.removeEventListener("terroir:workspace-navigation",guard);window.removeEventListener("beforeunload",unload);};},[holds]);
 // Denied access unmounts the workspace. Its lock is released here only when nothing is kept; a kept change is set aside from the refusal below.
 const denied=useCallback(()=>{if(!unsaved&&!keepsPlaceWork(actorUserId,{actorId,tenantId,venueId}))onDirty?.(false);},[onDirty,actorUserId,actorId,tenantId,venueId,unsaved]);
 return <FeatureAccessBoundary key={key} verify={verify} admitted={placesGranted} onDenied={denied} whenDenied={<DeniedKept actorUserId={actorUserId} scope={{actorId,tenantId,venueId}} onDirty={onDirty} unsaved={unsaved} onDiscard={()=>keep(null)}/>}>{authority=><VenuePlacesWorkspacePanel {...props} authority={authority??undefined} onOpened={markOpened} unsaved={unsaved} onUnsaved={keep}/>}</FeatureAccessBoundary>;
}
function VenuePlacesWorkspacePanel(props:Props&{authority?:VenuePlacesWorkspace;onOpened:()=>()=>void;unsaved:VenuePlaceDraft|null;onUnsaved:(draft:VenuePlaceDraft|null)=>void}){const{onDirty,onOpened,onUnsaved}=props;const base=useVenuePlaces(props.actorUserId,props.scope,props.locked,props.onCommitted,props.getServiceWork,props.authority,props.unsaved),baseActivate=base.activate,activate=useCallback(()=>{const closeOpened=onOpened(),closeBase=baseActivate();return()=>{closeOpened();closeBase();};},[onOpened,baseActivate]),controller={...base,activate};useEffect(()=>onDirty?.(controller.dirty),[controller.dirty,onDirty]);const kept=controller.unsaved;useLayoutEffect(()=>onUnsaved(kept),[kept,onUnsaved]);return <ActionIsland label="Places and moving bottles" hint="Name rooms and bins, and move sealed bottles between them." title="Rooms, bins and sealed bottles" dirty={controller.dirty} blockedMessage="Send or clear the place change before closing this."><PlacesWorkspace selected={props.selected} choices={props.choices} onChoose={props.onChoose} refText={props.refText} locked={props.locked} lockedHint={props.lockedHint} controller={controller}/></ActionIsland>;}
