import { describe, expect, it } from "vitest";

import { id, scope, stockRow } from "@/domains/custody/fixtures.test-helper";
import { projectCostFreeStockRow, projectCostFreeStockRows } from "@/domains/custody/stock-projection";
import { canViewFinancialCost, projectFinancialStockRow, type ServerFinancialContext } from "./financial-visibility";

const grant = {
  actorId: scope.actorId, tenantId: scope.tenantId, tenantKind: "business" as const,
  scopeKind: "venue" as const, venueId: scope.venueId,
  canViewCatalog: true, viewCost: true, revokedAt: null,
};
const context = (): ServerFinancialContext => ({ ...scope,
  actorActive: true, tenantActive: true, venueActive: true, grants: [grant] });
const privateRow = {
  ...stockRow, costMinor: "4500", currency: "USD", margin: 100, costSource: { secret: "PRIVATE_COST" },
  sourceJson: { invoice: "PRIVATE_INVOICE" }, actors: [{ email: "PRIVATE_ACTOR" }],
  locations: stockRow.locations.map((row) => ({ ...row, sourceJson: { cost: "PRIVATE_BIN_COST" } })),
  openBottles: stockRow.openBottles.map((row) => ({ ...row, openedByActor: "PRIVATE_OPENER", costMinor: "4500" })),
};

describe("canonical financial visibility and allowlisted projections", () => {
  it("allows cost only on one active canonical grant for the exact context", () => {
    expect(canViewFinancialCost(context(), scope)).toBe(true);
    expect(canViewFinancialCost({ ...context(), grants: [{ ...grant, scopeKind: "business_all", venueId: null }] }, scope)).toBe(true);
  });

  it("does not union broad catalog-only and narrow cost-only grants", () => {
    const grants = [
      { ...grant, scopeKind: "business_all", venueId: null, viewCost: false },
      { ...grant, canViewCatalog: false, viewCost: true },
    ];
    expect(canViewFinancialCost({ ...context(), grants }, scope)).toBe(false);
  });

  it.each(["actorId", "tenantId", "venueId"] as const)("denies another %s and a grant for another context", (field) => {
    expect(canViewFinancialCost(context(), { ...scope, [field]: id(99) })).toBe(false);
    expect(canViewFinancialCost({ ...context(), grants: [{ ...grant, [field]: id(99) }] }, scope)).toBe(false);
  });

  it.each(["actorActive", "tenantActive", "venueActive"] as const)("denies inactive %s", (field) => {
    expect(canViewFinancialCost({ ...context(), [field]: false }, scope)).toBe(false);
  });

  it("denies revoked, personal, malformed and role/persona-only authority", () => {
    expect(canViewFinancialCost({ ...context(), grants: [{ ...grant, revokedAt: "2026-10-04" }] }, scope)).toBe(false);
    expect(canViewFinancialCost({ ...context(), grants: [{ ...grant, tenantKind: "personal", scopeKind: "personal", venueId: null }] }, scope)).toBe(false);
    expect(canViewFinancialCost({ ...scope, persona: "restaurant", role: "owner", can_view_cost: true }, scope)).toBe(false);
    expect(canViewFinancialCost(null, scope)).toBe(false);
  });

  it("always drops raw costs, JSON, margin and private actor fields from lookup data", () => {
    const projected = projectCostFreeStockRow(privateRow, scope);
    expect(projected).toEqual(stockRow);
    const raw = JSON.stringify(projected);
    expect(raw).not.toMatch(/PRIVATE|cost|margin|actors|sourceJson|openedByActor/);
    expect(projectFinancialStockRow(privateRow, scope, { ...context(), grants: [{ ...grant, viewCost: false }] })).toEqual(stockRow);
  });

  it("adds only the validated money overlay for an authorized server context", () => {
    expect(projectFinancialStockRow(privateRow, scope, context())).toEqual({ ...stockRow, cost: { costMinor: "4500", currency: "USD" } });
    expect(JSON.stringify(projectFinancialStockRow(privateRow, scope, context()))).not.toMatch(/PRIVATE|margin|actors|sourceJson/);
  });

  it.each(["NaN", "-1", "1.5", "9223372036854775808", "0".repeat(10000)])("rejects malformed/overflow costs for authorized views", (costMinor) => {
    expect(() => projectFinancialStockRow({ ...privateRow, costMinor }, scope, context())).toThrow();
  });

  it("rejects another venue, nested bottle substitution and duplicate physical identities", () => {
    expect(() => projectCostFreeStockRow({ ...privateRow, venueId: id(99) }, scope)).toThrow("scope_mismatch");
    expect(() => projectCostFreeStockRow({ ...privateRow, openBottles: [{ ...stockRow.openBottles[0], venueId: id(99) }] }, scope)).toThrow();
    expect(() => projectCostFreeStockRows([stockRow, stockRow], scope)).toThrow("duplicate_bottle_identity");
  });
});
