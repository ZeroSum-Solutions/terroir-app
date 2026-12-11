import { z } from "zod";
export const MAX_COLLECTION_ROWS = 10000;
export const MAX_COLLECTION_TEXT_LENGTH = 200;
export const MAX_COLLECTION_LOCATION_DEPTH = 100;
export const COLLECTION_LOCATION_SEPARATOR = " / ";
export const MAX_COLLECTION_LOCATION_PATH_LENGTH = MAX_COLLECTION_LOCATION_DEPTH * MAX_COLLECTION_TEXT_LENGTH
    + (MAX_COLLECTION_LOCATION_DEPTH - 1) * COLLECTION_LOCATION_SEPARATOR.length;
export const COLLECTION_READ_PAGE_SIZE = 1000;
export const collectionIdSchema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const id = collectionIdSchema;
export const collectionTextSchema = z.string().trim().min(1).max(MAX_COLLECTION_TEXT_LENGTH);
const text = collectionTextSchema;
export const collectionScopeSchema = z.strictObject({ tenantId: id, actorId: id });
export const collectionAccessSchema = z.strictObject({ actorUserId: id, scope: collectionScopeSchema });
const consent = { consent: z.literal(true), consentVersion: z.literal("collection-v1"), sourceRef: z.string().trim().min(1).max(400) };
const common = { version: z.literal(1) };
export const photoCommandSchema = z.strictObject({ ...common, kind: z.literal("photo"), bottleId: id,
    objectPath: z.string().regex(/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(png|jpg|webp)$/),
    sha256: z.string().regex(/^[0-9a-f]{64}$/), mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
    byteSize: z.number().int().min(1).max(10485760), capturedAt: z.string().datetime(),
    semantics: z.enum(["exact_bottle", "label", "representative"]), rights: z.literal("owner-created") });
export const collectionCommandSchema = z.discriminatedUnion("kind", [
    z.strictObject({ ...common, kind: z.literal("identity"), producerName: text, wineName: text,
        vintageKind: z.enum(["unknown", "non_vintage", "year"]), vintageYear: z.number().int().min(1800).max(2200).nullable(),
        volumeMl: z.number().int().min(50).max(30000), rights: z.literal("owner-created"), ...consent }),
    z.strictObject({ ...common, kind: z.literal("location"), name: text, parentLocationId: id.nullable(), locationKind: z.enum(["personal_cellar", "room", "bin"]) }),
    z.strictObject({ ...common, kind: z.literal("add"), packageId: id, packageCount: z.number().int().min(1).max(100), locationId: id, ...consent }),
    z.strictObject({ ...common, kind: z.literal("move"), bottleId: id, locationId: id, expectedVersion: z.number().int().nonnegative() }),
    photoCommandSchema,
]).refine((c) => c.kind !== "identity" || (c.vintageKind === "year") === (c.vintageYear !== null))
    .refine((c) => c.kind !== "location" || (c.locationKind === "personal_cellar") === (c.parentLocationId === null));
export const collectionRequestSchema = z.strictObject({ version: z.literal(1), actorUserId: id, scope: collectionScopeSchema, operationKey: id, command: collectionCommandSchema })
    .refine((r) => r.command.kind !== "photo" || r.command.objectPath === `${r.scope.tenantId}/${r.command.bottleId}/${r.operationKey}.${r.command.mimeType === "image/jpeg" ? "jpg" : r.command.mimeType.split("/")[1]}`);
export type CollectionRequest = z.infer<typeof collectionRequestSchema>;
export type CollectionCommand = z.infer<typeof collectionCommandSchema>;
export const identitySchema = z.object({ package_id: id, wine_id: id, producer_name: text, wine_name: text,
    vintage_kind: z.enum(["unknown", "non_vintage", "year"]), vintage_year: z.number().int().nullable(), volume_ml: z.number().int().positive() });
export const locationSchema = z.strictObject({ id, name: text, parentId: id.nullable(), kind: z.enum(["personal_cellar", "room", "bin"]) });
export const bottleSchema = z.strictObject({ id, lotId: id, locationId: id, stateVersion: z.number().int().nonnegative(), status: z.enum(["sealed", "open", "closed"]), remainingMl: z.number().int().nonnegative(), identity: identitySchema });
export const photoSchema = z.strictObject({ id, bottleId: id, semantics: photoCommandSchema.shape.semantics, capturedAt: z.string(), recordedAt: z.string() });
export const collectionWorkspaceSchema = z.strictObject({ actorUserId: id, scope: collectionScopeSchema, tenantName: text,
    bottles: z.array(bottleSchema).max(MAX_COLLECTION_ROWS), locations: z.array(locationSchema).max(MAX_COLLECTION_ROWS), identities: z.array(identitySchema).max(MAX_COLLECTION_ROWS), photos: z.array(photoSchema).max(MAX_COLLECTION_ROWS) });
export type CollectionWorkspace = z.infer<typeof collectionWorkspaceSchema>;
export function canonicalCollectionRequest(value: unknown) { return JSON.stringify(collectionRequestSchema.parse(value)); }
const receiptBase = z.object({ version: z.literal(1), kind: z.literal("collection"), action: z.string(), operationKey: id, tenantId: id, venueId: z.null(), actorId: id, eventId: id, replayed: z.boolean() });
export function matchesCollectionReceipt(request: CollectionRequest, receipt: unknown): boolean {
    const parsed = receiptBase.safeParse(receipt);
    if (!parsed.success)
        return false;
    const r = parsed.data;
    if (r.operationKey !== request.operationKey || r.tenantId !== request.scope.tenantId || r.actorId !== request.scope.actorId || r.action !== request.command.kind)
        return false;
    const c = request.command;
    if (c.kind === "identity") {
        const p = z.object({ packageId: id, wineId: id, identitySnapshot: identitySchema }).safeParse(receipt);
        if (!p.success)
            return false;
        const i = p.data.identitySnapshot;
        return p.data.packageId === i.package_id && p.data.wineId === i.wine_id && i.producer_name === c.producerName && i.wine_name === c.wineName && i.vintage_kind === c.vintageKind && i.vintage_year === c.vintageYear && i.volume_ml === c.volumeMl;
    }
    if (c.kind === "location")
        return z.object({ locationId: id }).safeParse(receipt).success;
    if (c.kind === "add") {
        const p = z.object({ bottleIds: z.array(id), locationId: id, receiptId: id, lotId: id }).safeParse(receipt);
        return p.success && p.data.locationId === c.locationId && p.data.bottleIds.length === c.packageCount && new Set(p.data.bottleIds).size === c.packageCount;
    }
    if (c.kind === "move") {
        const p = z.object({ bottleId: id, locationId: id, postState: z.object({ stateVersion: z.number(), bottleId: id, tenantId: id, venueId: z.null() }) }).safeParse(receipt);
        return p.success && p.data.bottleId === c.bottleId && p.data.locationId === c.locationId && p.data.postState.stateVersion === c.expectedVersion + 1 && p.data.postState.bottleId === c.bottleId && p.data.postState.tenantId === request.scope.tenantId;
    }
    const p = z.object({ photoId: id, bottleId: id, objectPath: z.string() }).safeParse(receipt);
    return p.success && p.data.bottleId === c.bottleId && p.data.objectPath === c.objectPath;
}

export function matchesCollectionResponse(request:CollectionRequest,value:unknown):boolean {
 const parsed=z.strictObject({actorUserId:id,scope:collectionScopeSchema,operationKey:id,canonicalRequest:z.string(),receipt:z.unknown()}).safeParse(value);if(!parsed.success)return false;const r=parsed.data;return r.actorUserId===request.actorUserId&&r.scope.actorId===request.scope.actorId&&r.scope.tenantId===request.scope.tenantId&&r.operationKey===request.operationKey&&r.canonicalRequest===canonicalCollectionRequest(request)&&matchesCollectionReceipt(request,r.receipt);
}
