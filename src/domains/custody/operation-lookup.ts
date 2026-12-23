import { z } from "zod";

import { custodyId, custodyScopeSchema } from "./contract";

/** What a write at a venue can be stored as. A pour, a waste and their undo are all `physical_service`: the digest tells them apart. */
export const OPERATION_KINDS = [
  "receive", "reverse", "replace", "physical_materialize", "physical_materialize_batch", "physical_service", "bottle_disposal", "pour_comp",
  "count_session", "physical_count", "pos_observe", "pos_link", "pos_import", "pos_import_v2", "pos_mapping",
  "venue_place_create", "venue_sealed_move", "venue_sealed_batch_move",
] as const;

/**
 * What the database says about the caller's own entry with one operation key (migration 0190).
 *
 * `recorded` is final. It doesn't say the entry is the one the caller means: compare `payloadSha256` with
 * `hashCanonicalPayload([1, businessId, venueId, actorId, command])`, where `command` is what the write command stored.
 *
 * `not_recorded_yet` is true only at the moment of the read: the request may still be on its way. No caller may take a
 * new key or call the entry lost on it. The only thing to do is send the same entry again under the same key. The answer
 * is the same for another person's key, another venue and a right that was taken away.
 *
 * A read that failed is neither answer.
 */
export const operationAnswerSchema = z.discriminatedUnion("status", [
  z.strictObject({
    version: z.literal(1), status: z.literal("recorded"), kind: z.enum(OPERATION_KINDS),
    recordedAt: z.iso.datetime({ offset: true }), payloadSha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  z.strictObject({ version: z.literal(1), status: z.literal("not_recorded_yet") }),
]);
export type OperationAnswer = z.infer<typeof operationAnswerSchema>;

/** The body of GET /api/pilot/stock/operation: the answer with who asked, where and about which key. */
export const operationLookupSchema = z.strictObject({
  version: z.literal(1), actorUserId: custodyId, scope: custodyScopeSchema, operationKey: custodyId, answer: operationAnswerSchema,
});
export type OperationLookup = z.infer<typeof operationLookupSchema>;
