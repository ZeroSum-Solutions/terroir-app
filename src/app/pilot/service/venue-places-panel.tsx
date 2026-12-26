"use client";
import {FeatureAccessBoundary} from "./feature-access";
import {loadVenuePlaces,VenuePlacesDeniedError} from "./venue-places-api";
import type {VenuePlacesWorkspace} from "@/domains/custody/venue-place-contract";
import {useCallback,useEffect,useLayoutEffect,useRef,useState,type MutableRefObject} from "react";
import {PressButton} from "@/components/terroir-ui/press-button";
import {readVenuePlaceRecovery,setAsideVenuePlace,venuePlaceDraftDirty} from "@/domains/custody/venue-place-recovery";
import {ActionIsland} from "@/components/terroir-ui/action-island";
import type {LocalServiceWork} from "@/domains/custody/workflow-admission";
import type {CustodyScope} from "@/domains/custody/contract";
import type {LocatedBottle} from "@/domains/custody/stock-read";
import {useVenuePlaces} from "./use-venue-places";
import {PlacesWorkspace,type BottleChoice} from "./venue-places-workspace";
export {PlacesWorkspace};
type Props={actorUserId:string;scope:CustodyScope;selected:LocatedBottle|null;locked:boolean;lockedHint?:string;onCommitted:()=>void;onDirty?:(value:boolean)=>void;getServiceWork?:()=>LocalServiceWork}&BottleChoice;
// A null authority is the unread, collapsed state.
const placesGranted=(value:VenuePlacesWorkspace|null)=>value===null||value.permissions.managePlaces||value.permissions.placeSealed;
/** What a read that refused access stands for: a workspace that grants nothing. */
const noPlaceAccess=(actorUserId:string,scope:CustodyScope):VenuePlacesWorkspace=>({actorUserId,scope,permissions:{managePlaces:false,placeSealed:false},places:[]});
/** True when this device keeps a place change or draft that holds Service. An unreadable record holds nothing it can offer to move. */
function keepsPlaceWork(user:string,scope:CustodyScope){try{const s=readVenuePlaceRecovery(user,scope);return s.journal?.status==="uncertain"||venuePlaceDraftDirty(s.draft);}catch{return false;}}
/** Shown after access is refused: the way to let go of a kept change that can no longer be sent. */
function DeniedKept({actorUserId,scope,onDirty}:{actorUserId:string;scope:CustodyScope;onDirty?:(value:boolean)=>void}){
 const[,again]=useState(0),[notice,setNotice]=useState("");
 const set=()=>{if(setAsideVenuePlace(actorUserId,scope)){setNotice("Set aside. A copy stays on this device, and it won’t be sent.");onDirty?.(false);}else setNotice("This device couldn’t keep a copy, so nothing was set aside. The place change is still kept here.");again(n=>n+1);};
 return <>{keepsPlaceWork(actorUserId,scope)&&<><p>A place change is still kept on this device. It can’t be sent now. Setting it aside keeps a copy and lets you use Service again.</p><PressButton onClick={set}>Set this place change aside</PressButton></>}{notice&&<p role="status">{notice}</p>}</>;
}
export function VenuePlacesPanel(props:Props){
 const{actorUserId,scope:{actorId,tenantId,venueId}}=props;
 // A collapsed panel makes no network read; the first open starts its own load.
 const opened=useRef(false),unsavedRef=useRef(false),markOpened=useCallback(()=>{opened.current=true;return()=>{opened.current=false;};},[]),{onDirty}=props;
 const verify=useCallback((signal:AbortSignal)=>opened.current?loadVenuePlaces(actorUserId,{actorId,tenantId,venueId},signal).catch((error:unknown)=>{if(error instanceof VenuePlacesDeniedError&&!unsavedRef.current)return noPlaceAccess(actorUserId,{actorId,tenantId,venueId});throw error;}):Promise.resolve(null),[actorUserId,actorId,tenantId,venueId]);
 // Denied access unmounts the workspace. Its lock is released here only when nothing is kept; a kept change is set aside from the refusal below.
 const denied=useCallback(()=>{if(!keepsPlaceWork(actorUserId,{actorId,tenantId,venueId}))onDirty?.(false);},[onDirty,actorUserId,actorId,tenantId,venueId]);
 return <FeatureAccessBoundary key={`${actorUserId}:${actorId}:${tenantId}:${venueId}`} verify={verify} admitted={placesGranted} onDenied={denied} whenDenied={<DeniedKept actorUserId={actorUserId} scope={{actorId,tenantId,venueId}} onDirty={onDirty}/>}>{authority=><VenuePlacesWorkspacePanel {...props} authority={authority??undefined} onOpened={markOpened} unsavedRef={unsavedRef}/>}</FeatureAccessBoundary>;
}
function VenuePlacesWorkspacePanel(props:Props&{authority?:VenuePlacesWorkspace;onOpened:()=>()=>void;unsavedRef:MutableRefObject<boolean>}){const{onDirty,onOpened,unsavedRef}=props;const base=useVenuePlaces(props.actorUserId,props.scope,props.locked,props.onCommitted,props.getServiceWork,props.authority),baseActivate=base.activate,activate=useCallback(()=>{const closeOpened=onOpened(),closeBase=baseActivate();return()=>{closeOpened();closeBase();};},[onOpened,baseActivate]),controller={...base,activate};useEffect(()=>onDirty?.(controller.dirty),[controller.dirty,onDirty]);const kept=!!controller.unsaved;useLayoutEffect(()=>{unsavedRef.current=kept;return()=>{unsavedRef.current=false;};},[kept,unsavedRef]);return <ActionIsland label="Places and moving bottles" hint="Name rooms and bins, and move sealed bottles between them." title="Rooms, bins and sealed bottles" dirty={controller.dirty} blockedMessage="Send or clear the place change before closing this."><PlacesWorkspace selected={props.selected} choices={props.choices} onChoose={props.onChoose} refText={props.refText} locked={props.locked} lockedHint={props.lockedHint} controller={controller}/></ActionIsland>;}
