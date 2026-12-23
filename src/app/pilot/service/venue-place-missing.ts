import {venuePlaceName,venuePlacePath,type VenuePlace} from "@/domains/custody/venue-place-contract";
import type {VenuePlaceDraft} from "@/domains/custody/venue-place-recovery";

type Places=readonly VenuePlace[];
/** How far a place sits from the whole venue, or null when it or a place around it is no longer used. */
function depth(places:Places,placeId:string){try{return venuePlacePath(places,placeId).length;}catch{return null;}}
/** Whether a place, and every place around it, is still used. */
export const placeInUse=(places:Places,placeId:string)=>depth(places,placeId)!==null;
/** Where a new room or bin can go. The form offers these and the check below accepts only these. */
export function parentChoices(places:Places,placeKind:"room"|"bin"):VenuePlace[]{
 return places.filter(place=>{const steps=depth(places,place.placeId);return steps!==null&&steps<32&&(placeKind==="bin"||place.kind!=="bin");});
}
/** Where a bottle can move to from the place it is in. */
export function destinationChoices(places:Places,sourcePlaceId:string|null):VenuePlace[]{
 return places.filter(place=>place.placeId!==sourcePlaceId&&depth(places,place.placeId)!==null);
}

/** The record refuses spaces at either end, tabs and other hidden characters; keyboards and pasted text add them. */
export const tidy=(text:string)=>text.replace(/[\u0000-\u001f\u007f-\u009f]+/g," ").trim();
/** Returns only the text that needs to change before it can be sent. */
export function tidyVenuePlaceText(draft:VenuePlaceDraft):Partial<VenuePlaceDraft>|null{
 const field=draft.mode==="create"?"name":"reason",text=tidy(draft[field]);
 return text===draft[field]?null:{[field]:text};
}

/** The next thing the form still needs, in the order it is filled in, or null when it can be checked and sent. */
export function missingFromVenuePlace(draft:VenuePlaceDraft,places:Places):string|null{
 const fits=(text:string)=>venuePlaceName.safeParse(tidy(text)).success,among=(choices:VenuePlace[],id:string|null)=>choices.some(place=>place.placeId===id);
 if(draft.mode==="create"){
  if(!among(parentChoices(places,draft.placeKind),draft.parentId))return "Choose where the new place goes.";
  if(!tidy(draft.name))return "Give the new place a name.";
  return fits(draft.name)?null:"Use a shorter name, up to 200 characters.";
 }
 if(!draft.bottle||!draft.packageId||!draft.sourcePlaceId)return "Choose a sealed bottle, then press “Use this bottle”.";
 if(depth(places,draft.sourcePlaceId)===null)return "The place this bottle was in is no longer used. Choose the bottle again, then press “Use this bottle”.";
 if(!among(destinationChoices(places,draft.sourcePlaceId),draft.destinationPlaceId))return "Choose the new place.";
 if(!tidy(draft.reason))return "Say why it’s moving.";
 return fits(draft.reason)?null:"Use a shorter reason, up to 200 characters.";
}
