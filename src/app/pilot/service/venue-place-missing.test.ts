import {describe,expect,it} from "vitest";
import {bottle,id,scope,user,workspace} from "@/domains/custody/venue-place.fixtures.test-helper";
import {createVenueMoveRequest,createVenuePlaceRequest,type VenuePlace,type VenuePlacesWorkspace} from "@/domains/custody/venue-place-contract";
import {emptyVenuePlaceDraft,type VenuePlaceDraft} from "@/domains/custody/venue-place-recovery";
import {missingFromVenuePlace,tidyVenuePlaceText} from "./venue-place-missing";

const withPlaces=(change:(place:VenuePlace)=>VenuePlace):VenuePlacesWorkspace=>({...workspace,places:workspace.places.map(change)});
const closed=(...ids:string[])=>withPlaces(place=>ids.includes(place.placeId)?{...place,active:false}:place);
const deep:VenuePlacesWorkspace={...workspace,places:[...workspace.places,...Array.from({length:30},(_,n):VenuePlace=>({placeId:id(100+n),parentId:id(n?99+n:11),kind:"room",name:`Room ${n}`,active:true}))]};
const accepted=(draft:VenuePlaceDraft,places:VenuePlacesWorkspace)=>{const d={...draft,...tidyVenuePlaceText(draft)};try{
 if(d.mode==="create")createVenuePlaceRequest(user,scope,id(90),places,{placeId:id(91),parentId:d.parentId!,placeKind:d.placeKind,name:d.name});
 else createVenueMoveRequest(user,scope,id(90),places,d.bottle!,d.packageId!,d.sourcePlaceId!,d.destinationPlaceId!,d.reason,true);
 return true;}catch{return false;}};

describe("what the place form says is missing",()=>{
 it("agrees with what the record accepts, for every mix of place, kind and text",()=>{
  const texts=["","  ","Bin 1"," Bin 1 ","Bin\t1","\u0085Bin","é".repeat(200),"é".repeat(201),"🍷".repeat(200)],outcomes={ready:0,missing:0};
  for(const places of [workspace,closed(id(11)),closed(id(12)),closed(id(13)),deep])for(const text of texts){
   const drafts:VenuePlaceDraft[]=[];
   for(const parentId of [null,id(10),id(11),id(12),id(77),id(128),id(129)])for(const placeKind of ["room","bin"] as const)drafts.push({...emptyVenuePlaceDraft(),parentId,placeKind,name:text});
   for(const sourcePlaceId of [null,id(12),id(77)])for(const destinationPlaceId of [null,id(12),id(13),id(77)])drafts.push({...emptyVenuePlaceDraft(),mode:"move",bottle,packageId:id(23),sourcePlaceId,destinationPlaceId,reason:text});
   for(const draft of drafts){const ready=missingFromVenuePlace(draft,places.places)===null;outcomes[ready?"ready":"missing"]++;
    expect(ready,JSON.stringify({mode:draft.mode,parent:draft.parentId,kind:draft.placeKind,from:draft.sourcePlaceId,to:draft.destinationPlaceId,text:text.slice(0,8)})).toBe(accepted(draft,places));}
  }
  expect(outcomes.ready).toBeGreaterThan(50);expect(outcomes.missing).toBeGreaterThan(50);
 });
 it("names a chosen place that is no longer used, and turns a pasted tab into a space",()=>{
  const move:VenuePlaceDraft={...emptyVenuePlaceDraft(),mode:"move",bottle,packageId:id(23),sourcePlaceId:id(12),destinationPlaceId:id(13),reason:"For\tservice"};
  expect(missingFromVenuePlace(move,workspace.places)).toBeNull();expect(tidyVenuePlaceText(move)).toEqual({reason:"For service"});
  expect(missingFromVenuePlace(move,closed(id(13)).places)).toBe("Choose the new place.");
  expect(missingFromVenuePlace(move,closed(id(12)).places)).toContain("The place this bottle was in is no longer used.");
 });
});
