"use client";
import {FeatureAccessBoundary} from "./feature-access";
import {loadVenuePlaces} from "./venue-places-api";
import type {VenuePlacesWorkspace} from "@/domains/custody/venue-place-contract";
import {useCallback,useEffect,useRef,useState} from "react";
import {PressButton} from "@/components/terroir-ui/press-button";
import {readVenuePlaceRecovery,setAsideVenuePlace} from "@/domains/custody/venue-place-recovery";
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
export function VenuePlacesPanel(props:Props){
 const{actorUserId,scope:{actorId,tenantId,venueId}}=props;
 // A collapsed panel makes no network read; the first open starts its own load.
 const opened=useRef(false),markOpened=useCallback(()=>{opened.current=true;return()=>{opened.current=false;};},[]),{onDirty}=props;
 const verify=useCallback((signal:AbortSignal)=>opened.current?loadVenuePlaces(actorUserId,{actorId,tenantId,venueId},signal):Promise.resolve(null),[actorUserId,actorId,tenantId,venueId]);
 // Denied access unmounts the workspace; release its dirty lock so service actions are not orphaned.
 const denied=useCallback(()=>onDirty?.(false),[onDirty]);
 return <FeatureAccessBoundary key={`${actorUserId}:${actorId}:${tenantId}:${venueId}`} verify={verify} admitted={placesGranted} onDenied={denied} whenDenied={<SetAside actorUserId={actorUserId} scope={{actorId,tenantId,venueId}} onSetAside={props.onCommitted}/>}>{authority=><VenuePlacesWorkspacePanel {...props} authority={authority??undefined} onOpened={markOpened}/>}</FeatureAccessBoundary>;
}
function VenuePlacesWorkspacePanel(props:Props&{authority?:VenuePlacesWorkspace;onOpened:()=>()=>void}){const{onDirty,onOpened}=props;const base=useVenuePlaces(props.actorUserId,props.scope,props.locked,props.onCommitted,props.getServiceWork,props.authority),baseActivate=base.activate,activate=useCallback(()=>{const closeOpened=onOpened(),closeBase=baseActivate();return()=>{closeOpened();closeBase();};},[onOpened,baseActivate]),controller={...base,activate};useEffect(()=>onDirty?.(controller.dirty),[controller.dirty,onDirty]);return <ActionIsland label="Places and moving bottles" hint="Name rooms and bins, and move sealed bottles between them." title="Rooms, bins and sealed bottles" dirty={controller.dirty} blockedMessage="Send or clear the place change before closing this."><PlacesWorkspace selected={props.selected} choices={props.choices} onChoose={props.onChoose} refText={props.refText} locked={props.locked} lockedHint={props.lockedHint} controller={controller}/></ActionIsland>;}

/**
 * A place change with no answer stops every pour, and sending it again is refused once place management is gone, so
 * nothing else can end it. This sets it aside, after asking. It shows nothing of the change and sends nothing; the
 * stock is read again so pours can go on.
 */
function SetAside({actorUserId,scope,onSetAside}:{actorUserId:string;scope:CustodyScope;onSetAside:()=>void}){
 const[asking,setAsking]=useState(false),[done,setDone]=useState(false),[failed,setFailed]=useState(false);
 let waiting=false;try{waiting=!done&&readVenuePlaceRecovery(actorUserId,scope).journal?.status==="uncertain";}catch{/* An unreadable record is dealt with by the places panel. */}
 if(!waiting)return null;
 function confirm(){try{if(setAsideVenuePlace(readVenuePlaceRecovery(actorUserId,scope))){setDone(true);setAsking(false);onSetAside();return;}}catch{/* Falls through to the same words. */}setFailed(true);}
 return <div className="space-y-xs"><p>A place change that was never confirmed is still kept on this device, and it holds up pours. It can’t be sent now. Setting it aside leaves any room or move that was already recorded as it is.</p>
  {failed&&<p role="alert">This device couldn’t set it aside. Reload the page and try again.</p>}
  {asking?<><PressButton onClick={confirm}>Yes, set it aside</PressButton><PressButton onClick={()=>setAsking(false)}>Keep it</PressButton></>:<PressButton onClick={()=>setAsking(true)}>Set this place change aside</PressButton>}</div>;
}
