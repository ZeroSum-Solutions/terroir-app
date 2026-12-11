import {validPosCsvTime} from "./import-csv";
import {mappingCatalogSchema,recipeTerm,type PosMappingCatalog,type PosMappingVersion} from "./mapping-contract";
/** Positive rational recipe; all products/divisions are exact integer operations. */
export function convertPosMapping(quantity:string,numerator:string,denominator:string):number {
 if(!/^[1-9][0-9]{0,6}$/.test(quantity)||BigInt(quantity)>BigInt("1000000"))throw new Error("mapping_quantity_invalid");
 const n=BigInt(recipeTerm.parse(numerator)),d=BigInt(recipeTerm.parse(denominator)),product=BigInt(quantity)*n;
 if(product>BigInt("9223372036854775807")||product%d!==BigInt(0))throw new Error("mapping_fractional_or_overflow");
 const ml=product/d;if(ml<BigInt(1)||ml>BigInt(30000))throw new Error("mapping_volume_invalid");return Number(ml);
}
export type MappingSource={sourceItemId:string;sourceItemKind:"catalog_item"|"open_item"|"special_request"|"unknown";unit:string;quantity:string;occurredAt:string};
export type MappingAssessment={kind:"ready";version:PosMappingVersion;quantityMl:number}|{kind:"abstain";reason:string};
export function assessPosMapping(source:MappingSource,catalog:PosMappingCatalog,revisionAmbiguous=false):MappingAssessment {
 const parsed=mappingCatalogSchema.safeParse(catalog);if(!parsed.success)return {kind:"abstain",reason:"Mapping history is ambiguous or unavailable. Review this row manually."};
 if(revisionAmbiguous)return {kind:"abstain",reason:"Opaque source revisions have no authoritative ordering. Review this row manually."};
 if(source.sourceItemKind!=="catalog_item")return {kind:"abstain",reason:"Open, special and unknown items require explicit manual review."};
 if(!source.sourceItemId)return {kind:"abstain",reason:"No independent source item key was supplied. Labels and sale event IDs cannot supply it."};
 const instant=Date.parse(source.occurredAt);if(!validPosCsvTime(source.occurredAt)||!Number.isFinite(instant))return {kind:"abstain",reason:"Review the exact source event time."};
 const matches=parsed.data.versions.filter(v=>v.sourceItemId===source.sourceItemId&&v.sourceUnit===source.unit&&instant>=Date.parse(v.effectiveFrom)&&(v.effectiveTo===null||instant<Date.parse(v.effectiveTo)));
 if(matches.length!==1)return {kind:"abstain",reason:"Exactly one reviewed item/unit mapping must cover this event time. Review manually or append a reviewed version."};
 try{return {kind:"ready",version:matches[0],quantityMl:convertPosMapping(source.quantity,matches[0].recipeNumeratorMl,matches[0].recipeDenominatorUnits)};}
 catch{return {kind:"abstain",reason:"The pinned recipe cannot represent this quantity as 1–30000 whole ml. Review manually."};}
}
