export const POS_CSV_MAX_BYTES = 1_048_576;
export const POS_CSV_MAX_ROWS = 1000;
export const POS_CSV_HEADER = "source_event_id,source_revision,item_label,quantity,unit,financial_status,occurred_at";
export type PosCsvRow = { ordinal:number; sourceEventId:string; sourceRevision:string; itemLabel:string; quantity:string; unit:string; financialStatus:"sale"|"void"|"refund"; occurredAt:string };
export type PosCsvPreview = { rows: {ordinal:number;fields:string[];row:PosCsvRow|null;issues:string[]}[]; issues:string[] };
const safeText=(value:string,max:number)=>value.length>0&&value.length<=max&&value===value.trim()&&/^[\x20-\x7e]+$/.test(value)&&!/[",]/.test(value);
export function validPosCsvTime(value:string) {
 if(!/^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/.test(value))return false;
 const instant=Date.parse(value);return Number.isFinite(instant)&&new Date(instant).toISOString()===value.replace("Z",".000Z");
}
/** Deliberately restricted synthetic dialect; no RFC4180/Toast compatibility claim. */
export function previewPosCsv(content:string):PosCsvPreview {
 const issues:string[]=[];
 if(new TextEncoder().encode(content).length>POS_CSV_MAX_BYTES)issues.push("CSV exceeds 1 MiB.");
 if(/[^\x20-\x7e\n]/.test(content)||content.includes('"'))issues.push("Use ASCII fields, LF records and no quotes or control characters.");
 const lines=(content.endsWith("\n")?content.slice(0,-1):content).split("\n");
 if(lines[0]!==POS_CSV_HEADER)issues.push("Use the exact synthetic CSV v1 headers.");
 const data=lines.slice(1);if(data.length<1||data.length>POS_CSV_MAX_ROWS)issues.push("Use 1 to 1000 data rows.");
 const seen=new Set<string>();
 const rows=data.map((line,index)=>{
  const ordinal=index+1,fields=line.split(","),problems:string[]=[];
  const [sourceEventId="",sourceRevision="",itemLabel="",quantity="",unit="",financialStatus="",occurredAt=""]=fields;
  if(fields.length!==7)problems.push("Each row needs exactly seven unquoted fields.");
  if(!safeText(sourceEventId,200)||!safeText(sourceRevision,100)||!safeText(itemLabel,200))problems.push("Review bounded source event, opaque revision and item label.");
  if(!/^[1-9][0-9]{0,6}$/.test(quantity)||Number(quantity)>1000000)problems.push("Source quantity must be a whole number from 1 to 1000000.");
  if(!/^[a-z][a-z0-9_]{0,31}$/.test(unit))problems.push("Use a documented lowercase source unit of at most 32 characters.");
  if(!["sale","void","refund"].includes(financialStatus))problems.push("Commercial status must be sale, void or refund.");
  if(!validPosCsvTime(occurredAt))problems.push("Use a real UTC timestamp, YYYY-MM-DDTHH:mm:ssZ.");
  const identity=JSON.stringify([sourceEventId,sourceRevision]);if(seen.has(identity))problems.push("Duplicate source event and revision; no row can be silently dropped.");seen.add(identity);
  const row=problems.length?null:{ordinal,sourceEventId,sourceRevision,itemLabel,quantity,unit,financialStatus:financialStatus as PosCsvRow["financialStatus"],occurredAt};
  return {ordinal,fields,row,issues:problems};
 });
 return {rows,issues};
}
export function parsePosCsv(content:string):PosCsvRow[] {
 const preview=previewPosCsv(content);
 if(preview.issues.length||preview.rows.some(row=>row.issues.length))throw new Error("pos_import_invalid_source");
 return preview.rows.flatMap(row=>row.row?[row.row]:[]);
}
export async function posImportSha256(value:string) {
 const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));
 return [...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
}
