import {describe,it,expect} from "vitest";
import {TestStorage} from "@/domains/custody/fixtures.test-helper";
import {assessPosMapping} from "@/domains/pilot/pos/mapping-resolution";
import {parsePosCsvV2} from "@/domains/pilot/pos/import-v2-csv";
import {mappingCatalog,v2Csv,v2Request,v2Receipt,actorUserId,scope,id,firstMapping} from "@/domains/pilot/pos/mapping.fixtures.test-helper";
import {readV2Recovery,saveV2Draft,beginV2Import,readVerifiedV2Recovery,settleV2Import} from "@/domains/pilot/pos/import-v2-recovery";
import {canonicalPosImportV2Request} from "@/domains/pilot/pos/import-v2-contract";
import {posImportSha256} from "@/domains/pilot/pos/import-csv";
describe("C5 actual source resolution to retained immutable acknowledgement",()=>{
 it("pins exact source item/version/recipe and replays its retained meaning after later mapping changes",async()=>{const s=parsePosCsvV2(v2Csv)[0],resolved=assessPosMapping(s,mappingCatalog);expect(resolved).toMatchObject({kind:"ready",version:{versionId:firstMapping.versionId},quantityMl:300});const request=await v2Request(),storage=new TestStorage(),draft={fileName:request.command.fileName,content:v2Csv,reviews:[{ordinal:1,disposition:"accepted" as const,packageId:id(16),quantityMl:"300",reason:request.command.rows[0].reason,interpretation:"mapped" as const,mapping:firstMapping}]};const saved=saveV2Draft(readV2Recovery(actorUserId,scope,storage),draft,storage)!,digest=await posImportSha256(canonicalPosImportV2Request(request));expect(await beginV2Import(saved,request,digest,storage)).not.toBeNull();
  const later={...mappingCatalog,versions:[...mappingCatalog.versions.map(v=>({...v,headVersionId:id(999),...(v.ordinal===2?{effectiveTo:"2026-10-13T00:00:00Z"}:{})})),{...mappingCatalog.versions[1],versionId:id(999),headVersionId:id(999),ordinal:3,effectiveFrom:"2026-10-13T00:00:00Z",effectiveTo:null}]};expect(assessPosMapping(s,later).kind).toBe("ready");const retained=await readVerifiedV2Recovery(actorUserId,scope,storage);expect(canonicalPosImportV2Request(retained.journal!.request)).toBe(canonicalPosImportV2Request(request));const final=settleV2Import(request,{status:"confirmed",receipt:{...v2Receipt(request),replayed:true},requestSha256:digest},storage);expect(final?.journal?.receipt?.rows[0].mappingVersionId).toBe(firstMapping.versionId);
 });
});
