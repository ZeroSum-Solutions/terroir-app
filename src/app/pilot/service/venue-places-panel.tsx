"use client";
import {FeatureAccessBoundary} from "./feature-access";
import {loadVenuePlaces} from "./venue-places-api";
import type {VenuePlacesWorkspace} from "@/domains/custody/venue-place-contract";
import {useCallback,useEffect,useRef,useState} from "react";
import {keptVenuePlace,setAsideVenuePlace,type SetAsideResult} from "@/domains/custody/venue-place-recovery";
import {DiscardWay} from "./ask-first";
import {SetAside,SetAsideOutcome} from "./venue-places-set-aside";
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
/** What the page around the workspace needs from it, since the workspace leaves the page when access ends. */
type Kept={/** The stored text the screen last read. */onRead:(raw:string|null,damaged:boolean)=>void;onUnsaved:(discard:(()=>void)|null)=>void;sending:boolean;onSending:(value:boolean)=>void};
export function VenuePlacesPanel(props:Props){const{actorId,tenantId,venueId}=props.scope;return <VenuePlacesAccess key={`${props.actorUserId}:${actorId}:${tenantId}:${venueId}`} {...props}/>;}
function VenuePlacesAccess(props:Props){
 const{actorUserId,scope:{actorId,tenantId,venueId},onDirty,onCommitted}=props;
 // A collapsed panel makes no network read; the first open starts its own load.
 const opened=useRef(false),markOpened=useCallback(()=>{opened.current=true;return()=>{opened.current=false;};},[]);
 const verify=useCallback((signal:AbortSignal)=>opened.current?loadVenuePlaces(actorUserId,{actorId,tenantId,venueId},signal):Promise.resolve(null),[actorUserId,actorId,tenantId,venueId]);
 const read=useRef<{raw:string|null;damaged:boolean}|null>(null),onRead=useCallback((raw:string|null,damaged:boolean)=>{read.current={raw,damaged};},[]);
 const[discard,setDiscard]=useState<(()=>void)|null>(null),onUnsaved=useCallback((next:(()=>void)|null)=>setDiscard(()=>next),[setDiscard]),[sending,setSending]=useState(false);
 const[denied,setDenied]=useState<{raw:string|null;damaged:boolean;held:boolean;result?:SetAsideResult;at:number}|null>(null);
 // Denied access unmounts the workspace. Pours stay held while this device still keeps something that stops them, until that is set aside.
 // It stands for what the screen last read, so another tab's newer work is noticed, not cleared. This screen can't show that work, so if the person then sets it aside too, a copy is kept.
 const check=useCallback((result?:SetAsideResult)=>{const now=keptVenuePlace(actorUserId,{actorId,tenantId,venueId}),held=!!now?.held,shown=!result&&read.current||{raw:now?.raw??null,damaged:result==="changed"};setDenied(old=>({...(result==="failed"&&old||shown),held,result,at:(old?.at??0)+1}));onDirty?.(held);},[actorUserId,actorId,tenantId,venueId,onDirty]);
 function setAside(){if(!denied||sending)return;const result=setAsideVenuePlace(actorUserId,{actorId,tenantId,venueId},denied.raw,denied.damaged);check(result);if(result==="done")onCommitted();}
 return <FeatureAccessBoundary verify={verify} admitted={placesGranted} onDenied={check}
  whenDenied={denied&&<>{denied.result&&<SetAsideOutcome key={denied.at} result={denied.result}/>}{denied.held&&<SetAside sending={sending} onAsk={()=>setDenied(old=>old&&{...old,result:undefined})} onSetAside={setAside}/>}</>}
  whenHidden={<DiscardWay discard={discard} ask="Discard the unsaved place edit" result="The unsaved place edit was discarded."><p>An edit to a place change isn’t saved on this device. Discarding it changes nothing that was saved or sent.</p></DiscardWay>}>
  {authority=><VenuePlacesWorkspacePanel {...props} authority={authority??undefined} onOpened={markOpened} kept={{onRead,onUnsaved,sending,onSending:setSending}}/>}</FeatureAccessBoundary>;
}
function VenuePlacesWorkspacePanel({kept,...props}:Props&{authority?:VenuePlacesWorkspace;onOpened:()=>()=>void;kept:Kept}){
 const{onDirty,onOpened}=props,{onUnsaved}=kept,base=useVenuePlaces(props.actorUserId,props.scope,props.locked,props.onCommitted,props.getServiceWork,props.authority,kept),{activate:baseActivate,unsaved,discardUnpersisted}=base;
 const activate=useCallback(()=>{const closeOpened=onOpened(),closeBase=baseActivate();return()=>{closeOpened();closeBase();};},[onOpened,baseActivate]),controller={...base,activate};
 useEffect(()=>onDirty?.(controller.dirty),[controller.dirty,onDirty]);
 useEffect(()=>{onUnsaved(unsaved?discardUnpersisted:null);return()=>onUnsaved(null);},[unsaved,discardUnpersisted,onUnsaved]);
 return <ActionIsland label="Places and moving bottles" hint="Name rooms and bins, and move sealed bottles between them." title="Rooms, bins and sealed bottles" dirty={controller.dirty} blockedMessage="Send or clear the place change before closing this.">
  {base.asideResult&&<SetAsideOutcome key={base.asideResult.at} result={base.asideResult.result}/>}
  <PlacesWorkspace selected={props.selected} choices={props.choices} onChoose={props.onChoose} refText={props.refText} locked={props.locked} lockedHint={props.lockedHint} controller={controller}/></ActionIsland>;
}
