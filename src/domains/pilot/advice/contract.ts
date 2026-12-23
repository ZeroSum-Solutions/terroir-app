import { z } from "zod";
import { packageWord } from "@/lib/pilot/package-words";
import { ADVICE_RECORD_LIMIT, DISCOVER_FACT_LIMIT, DISCOVER_WINE_LIMIT } from "./limits";
export const adviceId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
export const adviceScopeSchema = z.strictObject({ actorUserId: adviceId, actorId: adviceId, tenantId: adviceId, venueId: adviceId.nullable() });
export type AdviceScope = z.infer<typeof adviceScopeSchema>;
export const wineFactsSchema = z.strictObject({ grapes: z.array(z.string().trim().min(1).max(100)).max(20), style: z.enum(["red", "white", "rose", "sparkling", "fortified"]).nullable(), sweetness: z.enum(["dry", "off_dry", "sweet"]).nullable(), body: z.enum(["light", "medium", "full"]).nullable() })
  .refine(f => new Set(f.grapes.map(g => g.toLowerCase())).size === f.grapes.length)
  .refine(f => f.grapes.length > 0 || f.style !== null || f.sweetness !== null || f.body !== null);
export const factAssertionCommandSchema = z.strictObject({ version: z.literal(1), packageId: adviceId, sourceKind: z.enum(["owner_label", "owner_tasting", "producer_document"]), sourceRef: z.string().trim().min(1).max(1000), observedAt: z.string().datetime({ offset: true }), rights: z.literal("owner-provided"), consent: z.literal(true), facts: wineFactsSchema });
export const assertionRequestSchema = z.strictObject({ scope: adviceScopeSchema, operationKey: adviceId, command: factAssertionCommandSchema });
export type AssertionRequest = z.infer<typeof assertionRequestSchema>;
export const assertionReceiptSchema = z.strictObject({ version: z.literal(1), kind: z.literal("wine_fact_assertion"), operationKey: adviceId, tenantId: adviceId, venueId: adviceId.nullable(), actorId: adviceId, assertionId: adviceId, recordedAt: z.string().datetime({ offset: true }), replayed: z.boolean() });
export function matchesAssertion(r: AssertionRequest, value: unknown): boolean { const p = assertionReceiptSchema.safeParse(value); return p.success && p.data.operationKey === r.operationKey && p.data.tenantId === r.scope.tenantId && p.data.venueId === r.scope.venueId && p.data.actorId === r.scope.actorId && Date.parse(p.data.recordedAt) >= Date.parse(r.command.observedAt); }
export const evidenceSchema = z.strictObject({ assertionId: adviceId, packageId: adviceId, sourceKind: factAssertionCommandSchema.shape.sourceKind, sourceRef: z.string().min(1).max(1000), observedAt: z.string().datetime({ offset: true }), recordedAt: z.string().datetime({ offset: true }), facts: wineFactsSchema });
export const adviceCandidateSchema = z.strictObject({ packageId: adviceId, producerName: z.string().max(1000), wineName: z.string().max(1000), vintageKind: z.enum(["unknown", "non_vintage", "year"]), vintageYear: z.number().int().nullable(), volumeMl: z.number().int().min(50).max(30000), /** Bottle, can, keg or bag in box. Null when the record never said. */ packageKind: z.string().max(50).nullable().optional(), sealedPackages: z.number().int().nonnegative(), openBottles: z.number().int().nonnegative(), evidence: z.array(evidenceSchema).max(DISCOVER_FACT_LIMIT) });
export type AdviceCandidate = z.infer<typeof adviceCandidateSchema>;
/** Exact labels previewed for consent; not a security hash or a provider field. */
export function adviceLabelBinding(c:AdviceCandidate):string {return JSON.stringify([c.producerName,c.wineName,c.vintageKind,c.vintageYear,c.volumeMl,...(c.packageKind?[c.packageKind]:[])]);}
/** The size and what it comes in: "250 ml can". Only the size when the container isn't known. */
export function sizeWords(c:Pick<AdviceCandidate,"volumeMl"|"packageKind">):string {return c.packageKind?`${c.volumeMl} ml ${packageWord(c.packageKind,1)}`:`${c.volumeMl} ml`;}
export const adviceWorkspaceSchema = z.strictObject({ scope: adviceScopeSchema, title: z.string().max(1000), observedAt: z.string().datetime(), canAssertFacts: z.boolean(), providerStatus:z.enum(["not_configured","configured"]), candidates: z.array(adviceCandidateSchema).max(DISCOVER_WINE_LIMIT) });
export type AdviceWorkspace = z.infer<typeof adviceWorkspaceSchema>;
export const adviceRequestSchema = z.strictObject({ scope: adviceScopeSchema, requestId: adviceId, task: z.enum(["pairing", "occasion"]), query: z.string().trim().min(1).max(500), consent: z.literal(true), consentVersion: z.literal("wine-advice-private-v1"), context:z.array(z.strictObject({packageId:adviceId,assertionIds:z.array(adviceId).max(ADVICE_RECORD_LIMIT),labelBinding:z.string().max(12300).optional()})).max(8) }).refine(r => new Set(r.context.map(c=>c.packageId)).size === r.context.length && r.context.every(c=>new Set(c.assertionIds).size===c.assertionIds.length));
export type AdviceRequest = z.infer<typeof adviceRequestSchema>;
/** Why a chosen wine was not ranked. The others are still ranked without it. */
export const adviceExclusionReasonSchema = z.enum(["missing_evidence", "conflicting_evidence"]);
export type AdviceExclusionReason = z.infer<typeof adviceExclusionReasonSchema>;
/** Something the sources disagree about that did not stop a wine being ranked. */
export const adviceNoteReasonSchema = z.enum(["grapes_differ", "sweetness_differs"]);
export type AdviceNoteReason = z.infer<typeof adviceNoteReasonSchema>;
const unique = (values: string[]) => new Set(values).size === values.length;
export const adviceResultSchema = z.strictObject({
  scope: adviceScopeSchema, requestId: adviceId, canonicalRequest: z.string(), checkedAt: z.string().datetime(),
  status: z.enum(["recommendation", "manual_review", "unavailable"]), reason: z.string().max(200),
  packageId: adviceId.nullable(), confidence: z.number().min(0).max(1).nullable(),
  /** The wines that were ranked. A chosen wine is either here or in `excluded`, never in both. */
  candidatePackageIds: z.array(adviceId).max(8),
  excluded: z.array(z.strictObject({ packageId: adviceId, reason: adviceExclusionReasonSchema })).max(8),
  notes: z.array(z.strictObject({ packageId: adviceId, reason: adviceNoteReasonSchema })).max(16),
  /** The recorded facts behind the recommended wine. Empty when nothing is recommended. */
  supportingAssertionIds: z.array(adviceId).max(ADVICE_RECORD_LIMIT),
  seller: z.literal("unavailable"),
}).refine(r => unique([...r.candidatePackageIds, ...r.excluded.map(e => e.packageId)]) && unique(r.supportingAssertionIds)
  && r.notes.every(n => r.candidatePackageIds.includes(n.packageId))
  && (r.status === "recommendation"
    ? r.packageId !== null && r.candidatePackageIds.includes(r.packageId) && r.confidence !== null && r.supportingAssertionIds.length > 0
    : r.packageId === null && r.confidence === null && r.supportingAssertionIds.length === 0));
export type AdviceResult = z.infer<typeof adviceResultSchema>;
export const recheckRequestSchema = z.strictObject({ scope: adviceScopeSchema, packageId: adviceId });
export const recheckResultSchema = z.strictObject({ scope: adviceScopeSchema, packageId: adviceId, checkedAt: z.string().datetime(), available: z.boolean(), /** The stock this check read, which replaces what was on screen. */ sealedPackages: adviceCandidateSchema.shape.sealedPackages, openBottles: adviceCandidateSchema.shape.openBottles, destination: z.string().nullable(), seller: z.literal("unavailable") })
  .refine(r => r.available === (r.sealedPackages > 0 || r.openBottles > 0));
export function sameAdviceScope(a: AdviceScope, b: AdviceScope) { return a.actorUserId === b.actorUserId && a.actorId === b.actorId && a.tenantId === b.tenantId && a.venueId === b.venueId; }
export function adviceQuery(scope: Pick<AdviceScope, "tenantId" | "venueId">) { return scope.venueId === null ? `?tenantId=${scope.tenantId}` : `?businessId=${scope.tenantId}&venueId=${scope.venueId}`; }
