// @vitest-environment node
import { describe, expect, it } from "vitest";

import { previewServiceCommand } from "@/domains/custody/physical-command";
import { posCommandSchema } from "@/domains/pilot/pos/contract";
import { SUMMARY_MAX_ROWS } from "@/domains/analytics/stock";
import { SETUP_WINE_BATCH_LIMIT, wineLineSchema } from "@/domains/setup/onboarding-contract";

import {
  MARKERS, SIZES, batches, businessName, leaveOpen, loadId, matchItems, materializeItems, mostSummaryRows, plannedTotals, receiptItems, saleItems, serviceGroups, wineLines,
  type Scope, type SeededBottle, type TenantName, type TenantSize,
} from "./load-plan";

const RUN = "0123456789ab";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/;
const id = (kind: string, n = 0) => loadId("fixture", "large", kind, n);
const scope: Scope = { actorId: id("actor"), tenantId: id("tenant"), venueId: id("venue") };
const listed = Array.from({ length: 7 }, (_, n) => ({ packageId: id("package", n), approvalId: id("approval", n) }));
const bottlesFor = (size: TenantSize): SeededBottle[] => Array.from({ length: plannedTotals(size).bottles }, (_, n) => ({
  tenantId: scope.tenantId, venueId: scope.venueId, bottleId: id("bottle", n), lotId: id("lot", n >> 1), wineId: id("wine", n % 7), packageId: listed[n % 7].packageId,
  capturedCapacityMl: 750, remainingMl: 750, stateVersion: 0, status: "sealed",
}));

/** Every key and command one business would send. */
function everything(tenant: TenantName, size: TenantSize) {
  const bottles = bottlesFor(size);
  const receipts = receiptItems(RUN, tenant, size, listed);
  const service = serviceGroups(RUN, tenant, size, scope, bottles).flat();
  const sales = saleItems(RUN, tenant, size, bottles, new Date("2026-06-01T12:00:00Z"));
  return { bottles, receipts, service, sales };
}

describe("the sizes", () => {
  it("make the large business larger than the item asks for", () => {
    const large = plannedTotals(SIZES.full.large);
    expect(large.finishedBottles).toBeGreaterThan(10_000);
    expect(large.events).toBeGreaterThanOrEqual(12_000);
    expect(large.receiptLines).toBeGreaterThanOrEqual(6_000);
    expect(plannedTotals(SIZES.full.small).events).toBeLessThan(200);
  });

  it("stay within what the assistant reads of a venue's stock, or it could never answer", () => {
    for (const size of Object.values(SIZES).flatMap((sizes) => Object.values(sizes))) expect(mostSummaryRows(size)).toBeLessThan(SUMMARY_MAX_ROWS);
    expect(mostSummaryRows(SIZES.full.large)).toBe(6_740);
    // The same totals with every delivery tracked by the bottle would not fit.
    expect(mostSummaryRows({ ...SIZES.full.large, tracked: { receipts: 6_200, packages: 3 }, sealed: { receipts: 0, packages: 0 } })).toBeGreaterThan(SUMMARY_MAX_ROWS);
  });

  it("keep one day's pours and sales under the most a windowed sales read takes", () => {
    const { poured, open, sales } = SIZES.full.large;
    expect(poured + open).toBeLessThan(5_000);
    expect(sales).toBeLessThan(5_000);
  });

  it.each([["full", "large"], ["full", "small"], ["trial", "large"], ["trial", "small"]] as const)("of %s %s can be carried out", (name, tenant) => {
    const size = SIZES[name][tenant];
    expect(size.poured + size.wasted + size.open).toBeLessThan(plannedTotals(size).bottles);
    // The database gives bottles to at most 1,000 packages of one delivery line.
    expect(size.tracked.packages).toBeLessThanOrEqual(1_000);
    // The size of its line is how the seed finds a tracked delivery.
    expect(size.tracked.packages).not.toBe(size.sealed.packages);
    expect(size.matched).toBeLessThan(size.sales);
    expect(size.sales).toBeLessThanOrEqual(size.poured);
    expect(size.wines).toBeLessThanOrEqual(SETUP_WINE_BATCH_LIMIT);
  });
});

describe("the generator", () => {
  it("writes exactly the planned totals at full size, each with its own key", () => {
    const size = SIZES.full.large, planned = plannedTotals(size);
    const { bottles, receipts, service, sales } = everything("large", size);
    expect(receipts).toHaveLength(planned.receiptLines);
    expect(bottles).toHaveLength(planned.bottles);
    expect(service).toHaveLength(planned.events);
    expect(service.filter((item) => item.command.kind === "close")).toHaveLength(planned.finishedBottles);
    expect(sales).toHaveLength(planned.sales);
    const keys = [...receipts, ...service, ...sales].map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((key) => UUID.test(key))).toBe(true);
  });

  it("gives the same writes for the same run, and other keys for another run or business", () => {
    const size = SIZES.trial.large;
    expect(everything("large", size)).toEqual(everything("large", size));
    const first = receiptItems(RUN, "large", size, listed)[0].key;
    expect(receiptItems("ba9876543210", "large", size, listed)[0].key).not.toBe(first);
    expect(receiptItems(RUN, "small", size, listed)[0].key).not.toBe(first);
  });

  it("states every bottle event against the state the one before it left", () => {
    const size = SIZES.trial.large, bottles = bottlesFor(size);
    const ends = serviceGroups(RUN, "large", size, scope, bottles).map((group, n) => {
      const { packageId: _package, ...sealed } = bottles[n];
      return group.reduce((state, item) => {
        expect(item.command.operationKey).toBe(item.key);
        return previewServiceCommand(item.command, state, scope);
      }, sealed);
    });
    expect(ends.filter((bottle) => bottle.status === "closed" && bottle.remainingMl === 0)).toHaveLength(size.poured + size.wasted);
    expect(ends.filter((bottle) => bottle.status === "open" && bottle.remainingMl === 600)).toHaveLength(size.open);
  });

  it("leaves a bottle of the first wine open, and loses no bottle", () => {
    const size = SIZES.full.large, bottles = bottlesFor(size), first = listed[0].packageId;
    const others = bottles.filter((bottle) => bottle.packageId !== first), mine = bottles.filter((bottle) => bottle.packageId === first);
    const order = leaveOpen(size, [...others, ...mine], first);
    expect(new Set(order.map((bottle) => bottle.bottleId)).size).toBe(bottles.length);
    expect(order[size.poured + size.wasted].packageId).toBe(first);
    expect(serviceGroups(RUN, "large", size, scope, order)[size.poured + size.wasted].map((item) => item.command.kind)).toEqual(["open", "pour"]);
    // So the first wine is always in stock, and the sales screen lists it as one to sell.
    for (const each of Object.values(SIZES).flatMap((tenants) => Object.values(tenants))) expect(each.open).toBeGreaterThan(0);
    expect(() => leaveOpen(size, others, first)).toThrow("no bottle of its first wine");
  });

  it("refuses a business with too few bottles or no wines", () => {
    expect(() => serviceGroups(RUN, "large", SIZES.trial.large, scope, bottlesFor(SIZES.trial.large).slice(0, 10))).toThrow("needs 205 bottles, the business has 10");
    expect(() => receiptItems(RUN, "large", SIZES.trial.large, [])).toThrow("no wines");
  });

  it("enters valid sales, none in the future, with the matched ones at the size of their pour", () => {
    const now = new Date("2026-06-01T12:00:00Z"), size = SIZES.full.large, bottles = bottlesFor(size);
    const sales = saleItems(RUN, "large", size, bottles, now).map((item) => posCommandSchema.parse(item.command));
    const ages = sales.map((sale) => (sale.kind === "observe" ? now.getTime() - Date.parse(sale.occurredAt) : Number.NaN));
    expect(Math.min(...ages)).toBeGreaterThan(0);
    expect(Math.max(...ages)).toBe(30 * 86_400_000);
    expect(ages.slice(0, size.matched).every((age) => age <= 50 * 60_000)).toBe(true);
    expect(new Set(sales.map((sale) => (sale.kind === "observe" ? sale.sourceEventId : ""))).size).toBe(size.sales);
    expect(sales[3]).toMatchObject({ packageId: bottles[3].packageId, quantityMl: 750, financialStatus: "sale" });
    const [match] = matchItems(RUN, "large", [{ observationId: id("sale"), physicalEventId: id("pour") }]);
    expect(posCommandSchema.parse(match.command)).toMatchObject({ kind: "link" });
  });

  it("gives receipts and bottle requests the fields the database takes", () => {
    const [costed, plain] = receiptItems(RUN, "small", SIZES.full.small, listed);
    expect(costed.command).toEqual({
      version: 1, kind: "receive", approval_id: listed[0].approvalId, package_id: listed[0].packageId, package_count: "2",
      source_ref: "Pennywhistle delivery 1", cost: { cost_minor: "1500", currency: "USD" },
    });
    expect(plain.command.cost).toBeNull();
    const { tracked, sealed } = SIZES.trial.large;
    expect(receiptItems(RUN, "large", SIZES.trial.large, listed).map((item) => item.command.package_count)).toEqual([
      ...Array.from({ length: tracked.receipts }, () => String(tracked.packages)), ...Array.from({ length: sealed.receipts }, () => String(sealed.packages)),
    ]);
    expect(materializeItems(RUN, "small", [id("lot")])[0].command).toEqual({ version: 1, lotId: id("lot") });
  });

  it("names each business by a word the other never uses", () => {
    for (const [tenant, other] of [["large", "small"], ["small", "large"]] as const) {
      const wines = wineLines(tenant, SIZES.full[tenant].wines).map((line) => wineLineSchema.parse(line));
      expect(new Set(wines.map((line) => `${line.producer} ${line.wine}`)).size).toBe(wines.length);
      expect(wines.every((line) => line.producer.startsWith(`${MARKERS[tenant]} `))).toBe(true);
      expect(JSON.stringify([wines, businessName(tenant, RUN)])).not.toContain(MARKERS[other]);
    }
    expect(() => wineLines("large", 121)).toThrow("1 to 120 wines");
  });

  it("splits a list into batches in order", () => {
    expect(batches([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(batches([], 2)).toEqual([]);
  });
});
