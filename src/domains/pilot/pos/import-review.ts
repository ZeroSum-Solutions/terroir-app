import {parsePosCsv} from "./import-csv";
import {posImportRowSchema,type PosImportRow} from "./import-contract";
import type {PosImportDraft} from "./import-recovery";
/** Explicit row interpretation only; source labels/quantities never resolve identity. */
export function reviewedPosImportRows(draft:PosImportDraft,approvedPackageIds:readonly string[],now=Date.now()):PosImportRow[]{
 const source=parsePosCsv(draft.content);if(source.length!==draft.reviews.length)throw new Error("pos_import_review_incomplete");
 return source.map((row,index)=>{
  const review=draft.reviews[index];if(Date.parse(row.occurredAt)>now)throw new Error("pos_import_future_source");if(review.ordinal!==row.ordinal||review.disposition==="unreviewed")throw new Error("pos_import_review_incomplete");
  if(review.disposition==="accepted"&&(!review.packageId||!approvedPackageIds.includes(review.packageId)||!/^[1-9][0-9]{0,4}$/.test(review.quantityMl)))throw new Error("pos_import_review_incomplete");
  return posImportRowSchema.parse({...row,disposition:review.disposition,reason:review.reason,packageId:review.disposition==="accepted"?review.packageId:null,quantityMl:review.disposition==="accepted"?Number(review.quantityMl):null});
 });
}
