import {actorUserId,scope,id,workspace} from "./fixtures.test-helper";
import {POS_CSV_HEADER,parsePosCsv,posImportSha256} from "./import-csv";
import {makePosImportRequest,canonicalPosImportRequest,type PosImportReceipt,type PosImportRequest} from "./import-contract";
export {actorUserId,scope,id};
export const csv=`${POS_CSV_HEADER}\nSale-A,z,Repeated wine,1,glass,sale,2026-10-10T12:00:00Z\nRefund-B,10,Repeated wine,2,glass,refund,2026-10-10T12:00:00Z\nVoid-C,1,Repeated wine,1,glass,void,2026-10-10T12:00:00Z\n`;
export const catalog={actorUserId,scope,packages:workspace.packages};
export async function importRequest(content=csv):Promise<PosImportRequest>{return makePosImportRequest(actorUserId,scope,id(700),"synthetic-sales.csv",content,parsePosCsv(content).map((row,index)=>({...row,disposition:index===2?"excluded" as const:"accepted" as const,reason:index===2?"Excluded by fixture review":"Reviewed exact package and ml",packageId:index===2?null:id(16),quantityMl:index===2?null:150})));}
export function importReceipt(request:PosImportRequest):PosImportReceipt{return {version:1,kind:"pos_import",operationKey:request.operationKey,tenantId:scope.tenantId,venueId:scope.venueId,actorId:scope.actorId,batchId:id(701),sourceSha256:request.command.contentSha256,reviewSha256:request.command.reviewSha256,stockEffect:"none",replayed:false,rows:request.command.rows.map((row,index)=>({ordinal:row.ordinal,disposition:row.disposition,observationId:row.disposition==="accepted"?id(710+index):null}))};}
export async function importAck(request:PosImportRequest){const canonicalRequest=canonicalPosImportRequest(request);return {actorUserId,scope,canonicalRequest,requestSha256:await posImportSha256(canonicalRequest),receipt:importReceipt(request)};}
