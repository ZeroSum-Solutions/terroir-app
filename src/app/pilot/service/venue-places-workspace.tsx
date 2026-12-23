"use client";
import {useEffect,useId,useRef} from "react";
import {PressButton} from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import type {LocatedBottle} from "@/domains/custody/stock-read";
import {venuePlacePath, type VenuePlace} from "@/domains/custody/venue-place-contract";
import type {useVenuePlaces} from "./use-venue-places";
import {SetAside} from "./venue-places-set-aside";
import {bottleStatusWord, refsFor, shortRef} from "./service-words";
import {destinationChoices, missingFromVenuePlace, parentChoices, tidyVenuePlaceText} from "./venue-place-missing";

const INPUT="mt-xs min-h-12 w-full rounded-[14px] border border-edge bg-surface px-sm text-base text-ink focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled";
const KIND:Record<VenuePlace["kind"],string>={venue:"Whole venue",room:"Room",bin:"Bin"};
const HEADING={uncertain:"Place change not confirmed yet",confirmed:"Place change recorded",rejected:"Place change refused"} as const;

/** `choices` lists the sealed bottles to pick from here, for people who can move bottles but can’t use the Service list above. */
export type BottleChoice={choices?:LocatedBottle[]|null;onChoose?:(bottleId:string)=>void;refText?:(bottleId:string)=>string};

/** Names a place by where it sits ("Cellar › Bin A5"). Two places with the same path get a short reference to tell them apart. */
function placeNamer(places:readonly VenuePlace[]){
 const path=(place:VenuePlace)=>{try{const names=venuePlacePath(places,place.placeId,false).filter(p=>p.kind!=="venue").reverse().map(p=>p.name);return names.length?names.join(" › "):place.name;}catch{return place.name;}};
 const ref=refsFor(places.map(place=>place.placeId)),counts=new Map<string,number>();for(const place of places)counts.set(path(place),(counts.get(path(place))??0)+1);
 return (placeId:string|null|undefined)=>{const place=places.find(p=>p.placeId===placeId);if(!place)return "an unknown place";const text=path(place);return (counts.get(text)??0)>1?`${text} (ref ${ref(place.placeId)})`:text;};
}

export function PlacesWorkspace({selected,choices,onChoose,refText=shortRef,locked,lockedHint,controller:p}:{selected:LocatedBottle|null;locked:boolean;lockedHint?:string;controller:ReturnType<typeof useVenuePlaces>}&BottleChoice){
 const activate=p.activate;useEffect(()=>activate(),[activate]);
 // The form and the sent change take turns on screen, so focus follows whichever one replaced the other. A saved change found on opening moves nothing.
 const nextId=useId(),formRef=useRef<HTMLDivElement>(null),sentRef=useRef<HTMLElement>(null),shown=useRef<string|null|undefined>(undefined);
 const sentKey=p.current?p.current.recovery.journal?.request.operationKey??null:undefined;
 useEffect(()=>{if(sentKey===undefined)return;const before=shown.current;shown.current=sentKey;if(before===undefined||before===sentKey||p.asideResult)return;(sentKey===null?formRef:sentRef).current?.focus();},[sentKey,p.asideResult]);
 // Saving or discarding an unsaved edit takes away the button that was pressed.
 const hadUnsaved=useRef(p.unsaved);
 useEffect(()=>{const had=hadUnsaved.current;hadUnsaved.current=p.unsaved;if(had&&!p.unsaved&&document.activeElement===document.body&&!formRef.current?.closest("[hidden]"))formRef.current?.focus();},[p.unsaved]);
 if(!p.current||!p.draft)return <div className="space-y-md"><p role="status">{p.notice||"Loading places…"}</p><PressButton disabled={p.loading||p.busy||!p.allowed} onClick={p.refresh}>Load places again</PressButton>{p.unreadable&&<SetAside sending={p.sending} disabled={p.loading||p.busy||!p.allowed} onAsk={p.askAside} onSetAside={p.setAside}/>}</div>;
 const{workspace,recovery}=p.current,d=p.draft,journal=recovery.journal,name=placeNamer(workspace.places);
 // A place that stopped being used leaves its menu, so the menu goes back to asking.
 const parents=parentChoices(workspace.places,d.placeKind),destinations=destinationChoices(workspace.places,d.sourcePlaceId),among=(choices:VenuePlace[],id:string|null)=>choices.some(place=>place.placeId===id)?id??"":"";
 const{managePlaces,placeSealed}=workspace.permissions,command=journal?.request.command,sendable=command?.kind==="create"?managePlaces:placeSealed;
 const allowed=d.mode==="create"?managePlaces:placeSealed,missing=allowed?missingFromVenuePlace(d,workspace.places):null,next=p.locked?null:missing??(allowed&&!p.confirmed?"Tick the box once you’ve checked it.":null);
 return <div ref={formRef} tabIndex={-1} className="min-w-0 space-y-md focus-ring">
  <p className="text-control">Add a room or bin, or move a sealed bottle to another place. Moving a bottle doesn’t change how much stock you have.</p>
  {p.notice&&<p role="status">{p.notice}</p>}
  {locked&&lockedHint&&<p role="status" className="text-control text-ink-soft">{lockedHint}</p>}
  <PressButton disabled={p.loading||p.busy||p.pending||p.unsaved||!p.allowed} onClick={p.refresh}>Refresh places</PressButton>
  {p.unsaved&&<div className="flex flex-wrap gap-sm">
   <PressButton disabled={p.busy||!p.allowed} onClick={p.retryUnpersisted}>Try saving this edit again</PressButton>
   <PressButton disabled={p.busy||!p.allowed} onClick={p.discardUnpersisted}>Discard this edit</PressButton>
  </div>}
  {journal&&command&&<section ref={sentRef} tabIndex={-1} className="space-y-sm break-words rounded-card border border-rule p-sm focus-ring" aria-label="Last place change">
   <h4 className="font-serif text-subheading">{HEADING[journal.status]}</h4>
   {command.kind==="move"?<p>Move bottle {refText(command.bottleId)} from {name(command.sourcePlaceId)} to {name(command.destinationPlaceId)}</p>
    :<p>Add {KIND[command.placeKind].toLowerCase()} “{command.name}” in {name(command.parentId)}</p>}
   {journal.receipt?.replayed&&<p>This was already recorded, so it wasn’t recorded twice.</p>}
   {p.pending?!sendable?<SetAside sending={p.sending} disabled={p.loading||p.busy||!p.allowed} onAsk={p.askAside} onSetAside={p.setAside}/>:<><PressButton disabled={p.busy||p.blocked||p.sending||locked||!p.allowed} onClick={()=>void p.send()}>Check and send the place change again</PressButton>{p.sending&&<p role="status">It is still being sent. Wait for the answer first.</p>}</>
    :<PressButton disabled={p.loading||p.busy||p.blocked||!p.allowed} onClick={p.clear}>{journal.status==="confirmed"?"Done":"Clear this place change"}</PressButton>}
   {journal.status==="rejected"&&<p>Places or the bottle changed before this arrived. Clear it, then try again.</p>}
  </section>}
  {!managePlaces&&!placeSealed&&<p>Your account can’t add places or move bottles here. Ask the restaurant’s owner if you need to.</p>}
  {!journal&&<>
  <label className="block text-control">What do you want to do?<SelectField aria-label="Place action" className={INPUT} value={d.mode} disabled={p.locked} onChange={e=>p.change({mode:e.target.value as "create"|"move"})}>
   <option value="create">Add a room or bin</option><option value="move">Move the chosen sealed bottle</option></SelectField></label>
  {d.mode==="create"?<>
   <p>Two places can share a name, so check where the new one goes.</p>
   <label className="block text-control">Goes in<SelectField aria-label="Parent place" className={INPUT} value={among(parents,d.parentId)} disabled={p.locked||!managePlaces} onChange={e=>p.change({parentId:e.target.value||null})}>
    <option value="">Choose where it goes</option>{parents.map(place=><option key={place.placeId} value={place.placeId}>{name(place.placeId)} · {KIND[place.kind]}</option>)}</SelectField></label>
   <label className="block text-control">Room or bin<SelectField aria-label="Place kind" className={INPUT} value={d.placeKind} disabled={p.locked||!managePlaces} onChange={e=>p.change({placeKind:e.target.value as "room"|"bin",parentId:null})}>
    <option value="room">Room</option><option value="bin">Bin</option></SelectField></label>
   <label className="block text-control">Name<input aria-label="Place name" className={INPUT} value={d.name} maxLength={400} disabled={p.locked||!managePlaces} onChange={e=>p.change({name:e.target.value})}/></label>
  </>:<>
   {choices?<label className="block text-control">Sealed bottle<SelectField aria-label="Sealed bottle to move" className={INPUT} value={choices.some(row=>row.bottle.bottleId===selected?.bottle.bottleId)?selected?.bottle.bottleId:""} disabled={p.locked||!placeSealed||!choices.length} onChange={e=>{if(e.target.value)onChoose?.(e.target.value);}}>
    <option value="">{choices.length?"Choose a sealed bottle":"No sealed bottles are set up here"}</option>{choices.map(row=><option key={row.bottle.bottleId} value={row.bottle.bottleId}>{row.identity.wineName} · {row.locationLabel} · bottle {refText(row.bottle.bottleId)}</option>)}</SelectField></label>
   :<p className="break-words">Chosen bottle: {selected?`${selected.identity.wineName} · ${selected.locationLabel} · ${bottleStatusWord(selected.bottle.status)} · bottle ${refText(selected.bottle.bottleId)}`:"none. Choose a sealed bottle above."}</p>}
   <PressButton disabled={p.locked||!placeSealed||!selected||selected.bottle.status!=="sealed"} onClick={()=>{if(selected)p.change({bottle:selected.bottle,packageId:selected.identity.packageId,sourcePlaceId:selected.custodyLocationId,destinationPlaceId:null});}}>Use this bottle</PressButton>
   {d.bottle&&<p className="break-words">Moving bottle {refText(d.bottle.bottleId)} from {name(d.sourcePlaceId)} · {d.bottle.remainingMl} of {d.bottle.capturedCapacityMl} ml. Choosing another bottle above won’t change this.</p>}
   <label className="block text-control">Move to<SelectField aria-label="Destination place" className={INPUT} value={among(destinations,d.destinationPlaceId)} disabled={p.locked||!placeSealed} onChange={e=>p.change({destinationPlaceId:e.target.value||null})}>
    <option value="">Choose the new place</option>{destinations.map(place=><option key={place.placeId} value={place.placeId}>{name(place.placeId)} · {KIND[place.kind]}</option>)}</SelectField></label>
   <label className="block text-control">Why is it moving?<input aria-label="Move reason" className={INPUT} value={d.reason} maxLength={400} disabled={p.locked||!placeSealed} onChange={e=>p.change({reason:e.target.value})}/></label>
  </>}
  <label className="flex min-h-11 items-start gap-sm text-control"><input className="mt-xs size-5 shrink-0" type="checkbox" aria-label="I checked this place change" checked={p.confirmed} disabled={p.locked||!allowed||!!missing} onChange={e=>{const tidy=e.target.checked?tidyVenuePlaceText(d):null;if(!tidy||p.change(tidy))p.setConfirmed(e.target.checked);}}/>
   <span>{d.mode==="move"?"This sealed bottle is in front of me and the new place is right.":"The name, room or bin, and where it goes are right."}</span></label>
  {next&&<p id={nextId}>{next}</p>}
  <div className="flex flex-wrap gap-sm">
   <PressButton aria-describedby={next?nextId:undefined} disabled={p.locked||!p.confirmed||!allowed||!!missing} onClick={()=>void p.send()}>{d.mode==="create"?"Add place":"Move bottle"}</PressButton>
   <PressButton disabled={p.loading||p.busy||p.pending||p.blocked||!p.allowed} onClick={p.clear}>Clear this change</PressButton>
  </div>
  </>}
  <details className="text-control"><summary className="min-h-11 cursor-pointer py-sm focus-ring">All places ({workspace.places.length})</summary>
   <ul className="space-y-xs">{workspace.places.map(place=><li key={place.placeId} className="break-words">{place.kind==="venue"?place.name:name(place.placeId)} · {KIND[place.kind]}{place.active?"":" · no longer used"}</li>)}</ul></details>
 </div>;
}
