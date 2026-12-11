import { z } from "zod";
import { custodyId } from "./contract";

/** Personal ownership is explicit; no synthetic business venue can stand in for it. */
export const ownerScopeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("business"), tenantId: custodyId, venueId: custodyId }),
  z.strictObject({ kind: z.literal("personal"), tenantId: custodyId, venueId: z.null() }),
]);
export type OwnerScope = z.infer<typeof ownerScopeSchema>;
