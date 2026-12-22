import {venuePlaceName} from "@/domains/custody/venue-place-contract";
import type {VenuePlaceDraft} from "@/domains/custody/venue-place-recovery";

/** Stray spaces at either end are refused by the record, and phone keyboards often add one. Returns only the text that needs to change. */
export function tidyVenuePlaceText(draft:VenuePlaceDraft):Partial<VenuePlaceDraft>|null{
 const field=draft.mode==="create"?"name":"reason",text=draft[field].trim();
 return text===draft[field]?null:{[field]:text};
}

/** The next thing the form still needs, in the order it is filled in, or null when it can be checked and sent. */
export function missingFromVenuePlace(draft:VenuePlaceDraft):string|null{
 const readable=(text:string)=>venuePlaceName.safeParse(text.trim()).success;
 if(draft.mode==="create"){
  if(!draft.parentId)return "Choose where the new place goes.";
  if(!draft.name.trim())return "Give the new place a name.";
  return readable(draft.name)?null:"Use a shorter name, up to 200 characters.";
 }
 if(!draft.bottle||!draft.packageId||!draft.sourcePlaceId)return "Choose a sealed bottle, then press “Use this bottle”.";
 if(!draft.destinationPlaceId)return "Choose the new place.";
 if(!draft.reason.trim())return "Say why it’s moving.";
 return readable(draft.reason)?null:"Use a shorter reason, up to 200 characters.";
}
