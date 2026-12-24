"use client";
import {FeatureAccessBoundary} from "./feature-access";
import {loadVenuePlaces,VenuePlacesDeniedError} from "./venue-places-api";
import type {VenuePlacesWorkspace} from "@/domains/custody/venue-place-contract";
import {useCallback,useEffect,useRef} from "react";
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
export function VenuePlacesPanel(props:Props){
 const{actorUserId,scope:{actorId,tenantId,venueId}}=props;
 // A collapsed panel makes no network read; the first open starts its own load.
 const opened=useRef(false),markOpened=useCallback(()=>{opened.current=true;return()=>{opened.current=false;};},[]),{onDirty}=props;
 const verify=useCallback((signal:AbortSignal)=>opened.current?loadVenuePlaces(actorUserId,{actorId,tenantId,venueId},signal).catch((error:unknown)=>{if(error instanceof VenuePlacesDeniedError)return noPlaceAccess(actorUserId,{actorId,tenantId,venueId});throw error;}):Promise.resolve(null),[actorUserId,actorId,tenantId,venueId]);
 // Denied access unmounts the workspace; release its dirty lock so service actions are not orphaned.
 const denied=useCallback(()=>onDirty?.(false),[onDirty]);
 return <FeatureAccessBoundary key={`${actorUserId}:${actorId}:${tenantId}:${venueId}`} verify={verify} admitted={placesGranted} onDenied={denied}>{authority=><VenuePlacesWorkspacePanel {...props} authority={authority??undefined} onOpened={markOpened}/>}</FeatureAccessBoundary>;
}
function VenuePlacesWorkspacePanel(props:Props&{authority?:VenuePlacesWorkspace;onOpened:()=>()=>void}){const{onDirty,onOpened}=props;const base=useVenuePlaces(props.actorUserId,props.scope,props.locked,props.onCommitted,props.getServiceWork,props.authority),baseActivate=base.activate,activate=useCallback(()=>{const closeOpened=onOpened(),closeBase=baseActivate();return()=>{closeOpened();closeBase();};},[onOpened,baseActivate]),controller={...base,activate};useEffect(()=>onDirty?.(controller.dirty),[controller.dirty,onDirty]);return <ActionIsland label="Places and moving bottles" hint="Name rooms and bins, and move sealed bottles between them." title="Rooms, bins and sealed bottles" dirty={controller.dirty} blockedMessage="Send or clear the place change before closing this."><PlacesWorkspace selected={props.selected} choices={props.choices} onChoose={props.onChoose} refText={props.refText} locked={props.locked} lockedHint={props.lockedHint} controller={controller}/></ActionIsland>;}
