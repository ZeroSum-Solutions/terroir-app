import { z } from "zod";

import { custodyId, custodyScopeSchema, parseContract } from "@/domains/custody/contract";
import { projectCostFreeStockRow, type StockDisplayRow } from "@/domains/custody/stock-projection";

const grantSchema = z.strictObject({
  actorId: custodyId, tenantId: custodyId, tenantKind: z.enum(["business", "personal"]),
  scopeKind: z.enum(["business_all", "venue", "personal"]), venueId: custodyId.nullable(),
  canViewCatalog: z.boolean(), viewCost: z.boolean(), revokedAt: z.string().nullable(),
});
const serverContextSchema = z.strictObject({
  ...custodyScopeSchema.shape,
  actorActive: z.boolean(), tenantActive: z.boolean(), venueActive: z.boolean(),
  grants: z.array(grantSchema).max(1000),
});
/** Construct only from authenticated server queries/RLS. This type is not proof of authorization. */
export type ServerFinancialContext = z.infer<typeof serverContextSchema>;

/** 0152 requires catalog and view_cost on ONE active covering grant; roles never grant access. */
export function canViewFinancialCost(value: unknown, currentScope: unknown): boolean {
  const context = serverContextSchema.safeParse(value);
  const scope = custodyScopeSchema.safeParse(currentScope);
  if (!context.success || !scope.success) return false;
  const resolved = context.data;
  if (!resolved.actorActive || !resolved.tenantActive || !resolved.venueActive
    || resolved.actorId !== scope.data.actorId || resolved.tenantId !== scope.data.tenantId
    || resolved.venueId !== scope.data.venueId) return false;
  return resolved.grants.some((grant) => grant.actorId === resolved.actorId
    && grant.tenantId === resolved.tenantId && grant.tenantKind === "business"
    && grant.revokedAt === null && grant.canViewCatalog && grant.viewCost
    && ((grant.scopeKind === "business_all" && grant.venueId === null)
      || (grant.scopeKind === "venue" && grant.venueId === resolved.venueId)));
}

const moneySchema = z.strictObject({
  costMinor: z.string().regex(/^(0|[1-9][0-9]{0,18})$/)
    .refine((value) => /^(0|[1-9][0-9]{0,18})$/.test(value)
      && BigInt(value) <= BigInt("9223372036854775807")),
  currency: z.string().regex(/^[A-Z]{3}$/),
});
export type FinancialStockProjection = StockDisplayRow & {
  cost?: z.infer<typeof moneySchema>;
};

/** Call server-side AFTER catalog authorization. Never send raw cost rows to the client. */
export function projectFinancialStockRow(
  value: unknown, currentScope: unknown, serverContext: unknown,
): FinancialStockProjection {
  const base = projectCostFreeStockRow(value, currentScope);
  if (!canViewFinancialCost(serverContext, currentScope)) return base;
  const row = value as Record<string, unknown>;
  if (row.costMinor === undefined && row.currency === undefined) return base;
  const cost = parseContract(moneySchema, { costMinor: row.costMinor, currency: row.currency });
  return { ...base, cost };
}
