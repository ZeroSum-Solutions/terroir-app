import {POS_CSV_HEADER,POS_CSV_MAX_BYTES,POS_CSV_MAX_ROWS,previewPosCsv,type PosCsvRow} from "./import-csv";
export const POS_CSV_V2_HEADER=POS_CSV_HEADER+",source_item_id,source_item_kind";
export type PosCsvV2Row=PosCsvRow&{sourceItemId:string;sourceItemKind:"catalog_item"|"open_item"|"special_request"|"unknown"};
export function previewPosCsvV2(content:string){
 const issues:string[]=[];
 if(new TextEncoder().encode(content).length>POS_CSV_MAX_BYTES)issues.push("CSV exceeds 1 MiB.");
 if(/[^\x20-\x7e\n]/.test(content)||content.includes('"'))issues.push("Use ASCII fields, LF records and no quotes or control characters.");
 const lines=(content.endsWith("\n")?content.slice(0,-1):content).split("\n"),data=lines.slice(1),fields=data.map(line=>line.split(","));
 if(lines[0]!==POS_CSV_V2_HEADER)issues.push("Choose synthetic CSV v2 and use its exact nine headers.");
 if(data.length<1||data.length>POS_CSV_MAX_ROWS)issues.push("Use 1 to 1000 data rows.");
 const common=previewPosCsv(POS_CSV_HEADER+"\n"+fields.map(parts=>parts.slice(0,7).join(",")).join("\n"));
 const rows=fields.map((parts,index)=>{const base=common.rows[index],problems=[...base?.issues??[]],sourceItemId=parts[7]??"",sourceItemKind=parts[8]??"";
 if(parts.length!==9)problems.push("Each v2 row needs exactly nine unquoted fields.");
 if(sourceItemId!==""&&(!/^[\x20-\x7e]+$/.test(sourceItemId)||sourceItemId!==sourceItemId.trim()||sourceItemId.length>200))problems.push("Use an exact bounded source item key or an empty key for manual review.");
 if(!["catalog_item","open_item","special_request","unknown"].includes(sourceItemKind))problems.push("State catalog_item, open_item, special_request or unknown explicitly.");
 const row:PosCsvV2Row|null=problems.length||!base?.row?null:{...base.row,sourceItemId,sourceItemKind:sourceItemKind as PosCsvV2Row["sourceItemKind"]};
 return {ordinal:index+1,fields:parts,row,issues:problems};});
 return {issues,rows};
}
export function parsePosCsvV2(content:string):PosCsvV2Row[]{const p=previewPosCsvV2(content);if(p.issues.length||p.rows.some(r=>r.issues.length))throw new Error("pos_import_v2_invalid_source");return p.rows.flatMap(r=>r.row?[r.row]:[]);}
