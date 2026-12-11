import {describe,it,expect} from "vitest";
import {parsePosCsv,POS_CSV_HEADER,posImportSha256} from "./import-csv";
import {parsePosCsvV2,previewPosCsvV2,POS_CSV_V2_HEADER} from "./import-v2-csv";
import {posImportRequestSchema} from "./import-contract";
import {validatePosImportV2Request,matchesPosImportV2Receipt,canonicalPosImportV2Request,posImportV2RowSchema,emptyV2Binding,makePosImportV2Request} from "./import-v2-contract";
import {v2Request,v2Receipt,v2Csv,actorUserId,scope,id} from "./mapping.fixtures.test-helper";
describe("explicit synthetic CSV v2 source and review binding",()=>{
 it("does not change v1 headers or let v1 infer a stable item key",async()=>{expect(()=>parsePosCsv(v2Csv)).toThrow();expect(()=>parsePosCsvV2(POS_CSV_HEADER+"\nx,z,Wine,1,glass,sale,2026-10-10T12:00:00Z")).toThrow();expect(posImportRequestSchema.safeParse(await v2Request()).success).toBe(false);});
 it("retains missing keys and explicit item kinds as valid source requiring manual review",async()=>{for(const kind of ["catalog_item","open_item","special_request","unknown"]){const content=v2Csv.replace("item-A,catalog_item",","+kind),source=parsePosCsvV2(content)[0];expect(source.sourceItemId).toBe("");const manual=await makePosImportV2Request(actorUserId,scope,id(200),"manual-v2.csv",content,[{...source,disposition:"accepted",reason:"Explicit manual interpretation",packageId:id(16),quantityMl:150,interpretation:"manual",...emptyV2Binding}]);expect(manual.command.rows[0].mappingVersionId).toBeNull();}});
 it.each(["\ufeff","\r","\u0000","\t","é",'"'])("refuses forbidden bytes %s without losing source rows",bad=>{const p=previewPosCsvV2(v2Csv+bad);expect(p.issues.length+p.rows.flatMap(r=>r.issues).length).toBeGreaterThan(0);expect(()=>parsePosCsvV2(v2Csv+bad)).toThrow();});
 it("retains malformed rows, rejects duplicate event/revision and exact version-specific field count",()=>{
  for(const content of [v2Csv.replace(",catalog_item",",unsupported"),v2Csv.replace("item-A"," key "),v2Csv.replace(",item-A,catalog_item",",item-A"),v2Csv.replace("2,glass","1.5,glass"),v2Csv+v2Csv.split("\n")[1]+"\n",v2Csv.replace("2026-10-10T12:00:00Z","2026-02-30T12:00:00Z")]){const p=previewPosCsvV2(content);expect(p.rows.length).toBeGreaterThan(0);expect(()=>parsePosCsvV2(content)).toThrow();}
 });
 it("enforces 1000 rows/1 MiB and exact source digest independently of review hash",async()=>{
  const row=v2Csv.split("\n")[1],content=POS_CSV_V2_HEADER+"\n"+Array.from({length:1000},(_,i)=>row.replace("Sale-1",`Sale-${i}`)).join("\n");expect(parsePosCsvV2(content)).toHaveLength(1000);expect(()=>parsePosCsvV2(content+"\n"+row.replace("Sale-1","overflow"))).toThrow();expect(()=>parsePosCsvV2(v2Csv+"x".repeat(1048576))).toThrow();
  const r=await v2Request();expect(await validatePosImportV2Request(r)).toEqual(r);expect(r.command.contentSha256).toBe(await posImportSha256(v2Csv));await expect(validatePosImportV2Request({...r,command:{...r.command,content:r.command.content.replace("item-A","item-B")}})).rejects.toThrow();
 });
 it("pins every mapped identity/basis and rejects changed body, fractional conversion or false manual binding",async()=>{
  const r=await v2Request();for(const patch of [{mappingHeadVersionId:id(999)},{mappingVersionId:id(998)},{mappingNumeratorMl:"151"},{sourceItemId:"item-B"}])await expect(validatePosImportV2Request({...r,command:{...r.command,rows:[{...r.command.rows[0],...patch}]}})).rejects.toThrow();
  expect(posImportV2RowSchema.safeParse({...r.command.rows[0],interpretation:"manual"}).success).toBe(false);expect(posImportV2RowSchema.safeParse({...r.command.rows[0],sourceItemKind:"open_item"}).success).toBe(false);expect(posImportV2RowSchema.safeParse({...r.command.rows[0],mappingNumeratorMl:"1",mappingDenominatorUnits:"3",quantityMl:1}).success).toBe(false);
  const receipt=v2Receipt(r);expect(matchesPosImportV2Receipt(r,receipt)).toBe(true);expect(matchesPosImportV2Receipt(r,{...receipt,rows:[{...receipt.rows[0],mappingVersionId:id(900)}]})).toBe(false);expect(canonicalPosImportV2Request(r)).toContain(r.command.rows[0].mappingVersionId!);
 });
});
