import { z } from "zod";

import { custodyId, custodyScopeSchema } from "./contract";

/** What a write at a venue can be stored as. A pour, a waste and their undo are all `physical_service`: the digest tells them apart.
 * The two batch kinds that 0184 closed are missing on purpose: the migration that opens them again adds them here and in the function. */
export const OPERATION_KINDS = [
  "receive", "reverse", "replace", "physical_materialize", "physical_service", "bottle_disposal", "pour_comp",
  "count_session", "physical_count", "pos_observe", "pos_link", "pos_import", "pos_import_v2", "pos_mapping",
  "venue_place_create", "venue_sealed_move",
] as const;

/**
 * What the database says about the caller's own entry with one operation key (migration 0190).
 *
 * `recorded` is final. It doesn't say the entry is the one the caller means; `payloadSha256` can prove that. It is the
 * digest of the normalised ledger command, `hashCanonicalPayload([1, businessId, venueId, actorId, command])`, and not of
 * the body the browser sent. `hashCanonicalPayload` runs on the server only, so a browser can't compare it by itself yet.
 * It can't be matched at all for a count confirmed or undone through the assistant (the server adds the session and note:
 * read the proposal instead), nor for entries whose key the server made, such as each sale inside an import.
 *
 * `not_recorded_yet` is true only at the moment of the read: the request may still be on its way. No caller may take a
 * new key or call the entry lost on it. The only thing to do is send the same entry again under the same key. If
 * that is refused, the entry stays unresolved, never "lost".
 *
 * It is also the answer for an entry the person can no longer see: another person's key, another venue, a right or account
 * that changed, no catalog right even where the write itself needs none, or a kind that is closed today.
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
