import { resolve } from "node:path";
import { z } from "zod";
import type { DriverObservation } from "./driver-invocation";
export const APP = "http://127.0.0.1:3130";
export const PROJECT = "terroir-next-ten-20261014";
export const MATRIX = ["320-daylight", "320-nocturne", "390-daylight", "390-nocturne"] as const;
export type Matrix = typeof MATRIX[number];
export type Criterion = `C${1|2|3|4|5|6|7|8|9|10}`;
const uuid = z.uuid(), hash = z.string().regex(/^[0-9a-f]{64}$/), integer = z.number().int().nonnegative();
export const scopeSchema = z.strictObject({ actorUserId: uuid, actorId: uuid, tenantId: uuid, venueId: uuid });
const reviewedRow = z.strictObject({ ordinal: integer.min(1).max(1000), disposition: z.enum(["accepted", "excluded", "invalid"]), packageId: uuid.nullable(), quantityMl: z.string().regex(/^\d{1,5}$/), reason: z.string().min(1).max(200) });
const scenarios = {
 C1: z.strictObject({}), C2: z.strictObject({}),
 C3: z.strictObject({ bottleId: uuid, undoEventId: uuid }),
 C4: z.strictObject({ fileName: z.string().max(200), csv: z.string().min(1).max(1048576), rows: z.array(reviewedRow).min(3).max(1000) }),
 C5: z.strictObject({ sourceItemId: z.string().min(80).max(200), sourceUnit: z.string().min(1).max(32), packageId: uuid, effectiveFrom: z.string().datetime(), nextEffectiveFrom: z.string().datetime(), numerator: z.string().regex(/^[1-9]\d{0,9}$/), denominator: z.string().regex(/^[1-9]\d{0,9}$/), evidence: z.string().min(1).max(200), fileName: z.string().max(200), csv: z.string().min(1).max(1048576) }),
 C6: z.strictObject({ rootId: uuid, bottleId: uuid, sourceId: uuid, roomName: z.string().min(80).max(400), reason: z.string().min(1).max(400) }),
 C7: z.strictObject({}), C8: z.strictObject({ search: z.string().min(1).max(200), sourceRef: z.string().min(1).max(390) }),
 C9: z.strictObject({ csv: z.string().min(1).max(65536), rows: z.array(z.strictObject({ ordinal: integer.min(1), search: z.string().min(1).max(200), packageId: uuid, planned: integer, arrived: integer, accepted: integer, excluded: integer, disposition: z.enum(["delivery_difference", "damage", "substitution", "excluded"]), reason: z.string().min(1).max(400) })).min(3).max(100) }),
 C10: z.strictObject({ sameLotId: uuid, minimumEligible: integer.min(251).max(20000) }),
};
export function scenario<C extends Criterion>(criterion: C, value: unknown) { return scenarios[criterion].parse(value) as z.infer<typeof scenarios[C]>; }
export const factsSchema = z.strictObject({
 counts: z.record(z.string(), integer), stockDigest: hash, auditDigest: hash, originalsDigest: hash,
 bottles: z.array(z.strictObject({ id: uuid, lotId: uuid, packageId: uuid, wineId: uuid, locationId: uuid, status: z.enum(["open", "sealed", "closed"]), retired: z.boolean(), ml: integer, version: integer, capacityMl: integer })).max(20000),
 balances: z.array(z.strictObject({ lotId: uuid, packageId: uuid, locationId: uuid, accountId: uuid, quantity: integer, version: integer })).max(20000),
 operations: z.array(z.strictObject({ id: uuid, key: uuid, kind: z.string(), canonicalSha256: hash })).max(20000),
 events: z.array(z.strictObject({ id: uuid, operationKey: uuid, bottleId: uuid.nullable(), lotId: uuid, locationId: uuid, kind: z.string(), reversesId: uuid.nullable(), before: z.record(z.string(), z.unknown()), after: z.record(z.string(), z.unknown()) })).max(20000),
 observations: z.array(z.strictObject({ id: uuid, sourceEventId: z.string(), sourceSystem: z.string(), revision: z.string(), status: z.string(), packageId: uuid, ml: integer })).max(20000),
 links: z.array(z.strictObject({ id: uuid, observationId: uuid, eventId: uuid })).max(20000),
 receipts: z.array(z.strictObject({ id: uuid, operationKey: uuid, packageId: uuid, packages: integer, volumeMl: integer })).max(20000),
 money: z.array(z.strictObject({ receiptId: uuid, minor: z.string().regex(/^\d+$/), currency: z.string(), basis: z.literal("per_package") })).max(20000),
 places: z.array(z.strictObject({ id: uuid, parentId: uuid.nullable(), name: z.string(), kind: z.string() })).max(10000),
 importRows: z.array(z.strictObject({ id: uuid, batchId: uuid, ordinal: integer.min(1), disposition: z.enum(["accepted", "excluded", "invalid"]), packageId: uuid.nullable(), ml: integer.nullable(), observationId: uuid.nullable(), mappingVersionId: uuid.nullable() })).max(20000),
 mappings: z.array(z.strictObject({ id: uuid, seriesId: uuid, ordinal: integer.min(1), packageId: uuid, from: z.string().datetime({ offset: true }), numerator: integer.min(1), denominator: integer.min(1) })).max(20000), batches: z.array(z.strictObject({ id: uuid, version: z.union([z.literal(1), z.literal(2)]), rowCount: integer.min(1).max(1000), operationId: uuid })).max(20000),
 sessions: z.array(z.strictObject({ id: uuid, operationKey: uuid, selector: z.record(z.string(), z.unknown()), cutoff: z.string(), reconciledOperationKey: uuid.nullable() })).max(20000),
});
export type Facts = z.infer<typeof factsSchema>;
const binding = { version: z.literal(1), project: z.literal(PROJECT), app: z.literal(APP), criterion: z.enum(["C1","C2","C3","C4","C5","C6","C7","C8","C9","C10"]), matrix: z.enum(MATRIX), caseId: uuid, challenge: uuid, runId: uuid, sourceSha256: hash, ownershipSha256: hash, querySha256: hash, previewSha256: hash, observedAt: z.string().datetime() };
export const bindSchema = z.strictObject({ ...binding, scope: scopeSchema, user: z.strictObject({ email: z.email().max(254), password: z.string().min(12).max(256) }), longLabel: z.string().min(80).max(400), scenario: z.unknown(), before: factsSchema });
export const previewSchema = z.strictObject(binding);
export const readbackSchema = z.strictObject({ ...binding, after: factsSchema });
export type Bound = z.infer<typeof bindSchema>;
export const TAGS = "@keyboard @reduced-motion @overflow @hit-target @focus @recovery @long-identities @ledger";

// The checkout root is derived from this module location, never from the caller.
const REPO_ROOT = resolve(__dirname, "../..");
const BROWSER_ROOT = REPO_ROOT + "/e2e/next-ten/";
export function driverVersion(configFile: string | undefined, metadata: Record<string, unknown>): 1 | 2 {
  if (configFile === BROWSER_ROOT + "playwright.config.ts" && metadata.nextTenDriverVersion === undefined) return 1;
  if (configFile === BROWSER_ROOT + "playwright.v2.config.ts" && metadata.nextTenDriverVersion === 2) return 2;
  throw new Error("Explicit owned browser SOURCE config required");
}
const ownedRoot = REPO_ROOT + "/.tmp/";
const admissionRef = z.strictObject({ path: z.string().regex(new RegExp("^" + ownedRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "next-ten-20261014/admission-[0-9a-f]{32}/admission\\.json$")), sha256: hash });
const producerRef = z.strictObject({ path: z.string().regex(new RegExp("^" + ownedRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "next-ten-registry-authorities-v2/[0-9a-f]{32}\\.before\\.json$")), sha256: hash });
const entryProjection = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("bind"), binding: previewSchema, counts: z.record(z.string(), integer) }),
  z.strictObject({ action: z.literal("attest"), binding: previewSchema }),
  z.strictObject({ action: z.literal("readback"), binding: previewSchema, counts: z.record(z.string(), integer) }),
]);
export type BrowserEntryProjection = z.infer<typeof entryProjection>;
export type ArtifactRef = z.infer<typeof admissionRef>;
export type BrowserContinuity = { admission: ArtifactRef; producer: ArtifactRef; registrySha256: string };
export type BrowserEntryEvidence = { entry: ArtifactRef; projection: BrowserEntryProjection; driver: DriverObservation };
export function sameBrowserContinuity(a: BrowserContinuity, b: BrowserContinuity) {
  return a.registrySha256 === b.registrySha256 && a.admission.path === b.admission.path && a.admission.sha256 === b.admission.sha256
    && a.producer.path === b.producer.path && a.producer.sha256 === b.producer.sha256;
}
export type DriverReply<T> = { payload: T; continuity: BrowserContinuity | null; entry: ArtifactRef | null; entryProjection: BrowserEntryProjection | null };
type PayloadSchema = typeof bindSchema | typeof previewSchema | typeof readbackSchema;
type BrowserPayload = Bound | z.infer<typeof previewSchema> | z.infer<typeof readbackSchema>;
export function driverReply(schema: typeof bindSchema, version: 1 | 2, value: unknown): DriverReply<Bound>;
export function driverReply(schema: typeof readbackSchema, version: 1 | 2, value: unknown): DriverReply<z.infer<typeof readbackSchema>>;
export function driverReply(schema: typeof previewSchema, version: 1 | 2, value: unknown): DriverReply<z.infer<typeof previewSchema>>;
export function driverReply(schema: PayloadSchema, version: 1 | 2, value: unknown): DriverReply<BrowserPayload> {
  if (version === 1) {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new Error("Owned browser v1 payload refused; raw values withheld");
    return { payload: parsed.data, continuity: null, entry: null, entryProjection: null };
  }
  const parsed = z.strictObject({ version: z.literal(2), kind: z.literal("next-ten-admitted-browser-reply"),
    payload: z.unknown(), admission: admissionRef, producer: producerRef, registrySha256: hash, entry: admissionRef, entryProjection }).safeParse(value);
  if (!parsed.success) throw new Error("Owned browser v2 envelope refused; raw values withheld");
  const inner = schema.safeParse(parsed.data.payload);
  if (!inner.success) throw new Error("Owned browser v2 payload refused; raw values withheld");
  const { entry, entryProjection: projection, ...bound } = parsed.data;
  const payload = inner.data;
  if (entry.path === bound.admission.path) throw new Error("Distinct fresh browser entry evidence required");
  const expectedAction = schema === bindSchema ? "bind" : schema === previewSchema ? "attest" : "readback";
  if (projection.action !== expectedAction) throw new Error("Browser entry action binding refused");
  const sameFlat = (a: Record<string, unknown>, b: Record<string, unknown>) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => Object.hasOwn(b, key) && a[key] === b[key]);
  const expectedBinding = Object.fromEntries(Object.entries(payload).filter(([key]) => Object.hasOwn(previewSchema.shape, key)));
  if (!sameFlat(projection.binding, expectedBinding)) throw new Error("Browser entry payload binding refused");
  if (projection.action !== "attest") {
    const bind = projection.action === "bind" ? bindSchema.safeParse(payload) : null;
    const readback = projection.action === "readback" ? readbackSchema.safeParse(payload) : null;
    const counts = bind?.success ? bind.data.before.counts : readback?.success ? readback.data.after.counts : null;
    if (!counts || !sameFlat(projection.counts, counts)) throw new Error("Browser entry count binding refused");
  }
  return { payload, entry, entryProjection: projection, continuity: { admission: bound.admission, producer: bound.producer, registrySha256: bound.registrySha256 } };
}
