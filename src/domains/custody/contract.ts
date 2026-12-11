import { z } from "zod";

export const custodyId = z.string().regex(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
).transform((value) => value.toLowerCase());
export const wholeMl = z.number().int().min(0).max(2_147_483_647);
export const stateVersion = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const expectedVersion = stateVersion.max(Number.MAX_SAFE_INTEGER - 1);
export const custodyScopeSchema = z.strictObject({
  actorId: custodyId,
  tenantId: custodyId,
  venueId: custodyId,
});
export type CustodyScope = z.infer<typeof custodyScopeSchema>;

export class CustodyContractError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "CustodyContractError";
  }
}

export function parseContract<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new CustodyContractError("invalid_contract");
  return parsed.data;
}

export function sameScope(left: CustodyScope, right: CustodyScope): boolean {
  return left.actorId === right.actorId
    && left.tenantId === right.tenantId && left.venueId === right.venueId;
}
