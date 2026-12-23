import { z } from "zod";
import { custodyId,custodyScopeSchema,sameScope } from "@/domains/custody/contract";
const text=(max:number)=>z.string().trim().min(1).max(max).refine(v=>!/[\u0000-\u001f\u007f]/.test(v));
export const posCommandSchema=z.discriminatedUnion("kind",[
 z.strictObject({version:z.literal(1),kind:z.literal("observe"),sourceSystem:z.literal("manual_pos"),sourceEventId:text(200),sourceRevision:text(100),packageId:custodyId,quantityMl:z.number().int().min(1).max(30000),financialStatus:z.enum(["sale","void","refund"]),occurredAt:z.string().datetime({offset:true}),sourceRef:text(200),provenance:z.literal("manual")}),
 z.strictObject({version:z.literal(1),kind:z.literal("link"),observationId:custodyId,physicalEventId:custodyId}),
]);
export const posRequestSchema=z.strictObject({actorUserId:custodyId,scope:custodyScopeSchema,operationKey:custodyId,command:posCommandSchema});
export type PosRequest=z.infer<typeof posRequestSchema>;
const receiptBase={version:z.literal(1),kind:z.literal("pos_corroboration"),operationKey:custodyId,tenantId:custodyId,venueId:custodyId,actorId:custodyId,stockEffect:z.literal("none"),replayed:z.boolean()};
export const posReceiptSchema=z.discriminatedUnion("action",[
 z.strictObject({...receiptBase,action:z.literal("observe"),observationId:custodyId}),
 z.strictObject({...receiptBase,action:z.literal("link"),observationId:custodyId,physicalEventId:custodyId,linkId:custodyId}),
]);
export function canonicalPosRequest(value:unknown){return JSON.stringify(posRequestSchema.parse(value));}
export function matchesPosReceipt(request:PosRequest,value:unknown){const p=posReceiptSchema.safeParse(value);if(!p.success)return false;const r=p.data;return r.operationKey===request.operationKey&&r.actorId===request.scope.actorId&&r.tenantId===request.scope.tenantId&&r.venueId===request.scope.venueId&&r.action===request.command.kind&&(request.command.kind!=="link"||r.action==="link"&&r.observationId===request.command.observationId&&r.physicalEventId===request.command.physicalEventId);}
export const posAcknowledgementSchema=z.strictObject({actorUserId:custodyId,scope:custodyScopeSchema,canonicalRequest:z.string(),receipt:posReceiptSchema});
export function matchesPosAcknowledgement(request:PosRequest,value:unknown){const p=posAcknowledgementSchema.safeParse(value);return p.success&&p.data.actorUserId===request.actorUserId&&sameScope(p.data.scope,request.scope)&&p.data.canonicalRequest===canonicalPosRequest(request)&&matchesPosReceipt(request,p.data.receipt);}
export const posPackageSchema=z.strictObject({packageId:custodyId,label:z.string().min(1).max(2200),volumeMl:z.number().int().min(50).max(30000)});
export const posObservationSchema=z.strictObject({id:custodyId,packageId:custodyId,sourceSystem:z.enum(["manual_pos","synthetic_toast","synthetic_csv_v1","synthetic_csv_v2"]),sourceEventId:z.string().min(1).max(200),sourceRevision:z.string().min(1).max(100),quantityMl:z.number().int().min(1).max(30000),financialStatus:z.enum(["sale","void","refund"]),occurredAt:z.string().datetime({offset:true}),recordedAt:z.string().datetime({offset:true}),sourceRef:z.string().min(1).max(200),provenance:z.enum(["manual","synthetic"])});
export const posEventSchema=z.strictObject({id:custodyId,packageId:custodyId,bottleId:custodyId,quantityMl:z.number().int().min(1).max(30000),occurredAt:z.string().datetime({offset:true}),undone:z.boolean(),
 /** Given away and recorded as a comp. No sale is expected for it, and the database refuses to match one. */
 comped:z.literal(true).optional()});
export const posLinkSchema=z.strictObject({id:custodyId,observationId:custodyId,physicalEventId:custodyId,linkedAt:z.string().datetime({offset:true})});
/** The dates a read covers, so a window is never taken for the venue's whole history. */
export const posPeriodSchema=z.strictObject({from:z.string().datetime({offset:true}),to:z.string().datetime({offset:true}),latest:z.boolean(),shortened:z.boolean(),/** Set when these dates stop where the newer ones start, because repeating the usual hours was too much for one read. */noOverlap:z.literal(true).optional()});
export type PosPeriod=z.infer<typeof posPeriodSchema>;
export const posWorkspaceSchema=z.strictObject({actorUserId:custodyId,scope:custodyScopeSchema,permission:z.boolean(),packages:z.array(posPackageSchema).max(10000),/** Wines in the sales and pours that are no longer on the list. They can be named but not chosen. */names:z.array(posPackageSchema.omit({volumeMl:true})).max(10000).optional(),observations:z.array(posObservationSchema).max(10000),events:z.array(posEventSchema).max(10000),links:z.array(posLinkSchema).max(10000),period:posPeriodSchema.optional(),testFiles:z.boolean().optional()}).refine(w=>w.permission||[w.packages,w.names??[],w.observations,w.events,w.links].every(a=>a.length===0));
export type PosWorkspace=z.infer<typeof posWorkspaceSchema>;
/** Every wine the sales and pours on screen can be named by. */
export function posWineNames(workspace:Pick<PosWorkspace,"packages"|"names">):ReadonlyMap<string,string>{return new Map([...workspace.names??[],...workspace.packages].map(p=>[p.packageId,p.label]));}
export function linkableEvents(workspace:PosWorkspace,observationId:string){const o=workspace.observations.find(o=>o.id===observationId);if(!o||o.financialStatus!=="sale"||workspace.links.some(l=>l.observationId===o.id))return[];return workspace.events.filter(e=>!e.undone&&!e.comped&&e.packageId===o.packageId&&e.quantityMl===o.quantityMl&&!workspace.links.some(l=>l.physicalEventId===e.id));}
