import { z } from "zod";

import { scopeOf } from "./context";
import { rowCap, TOOL_CAPABILITIES, ToolRefusal, toolUuid, isoTime, type AgentTool, type EvidenceRef } from "./contract";
import { evidenceRef, wineLabel } from "./labels";
import { assertScoped, type StockSnapshot, type ToolPorts, type WineIdentity } from "./ports";

const inputSchema = z.strictObject({
  packageId: toolUuid.optional().describe("Only this package (a wine in one bottle size)."),
  wineId: toolUuid.optional().describe("Only this wine, in every bottle size."),
});
export type StockOnHandInput = z.infer<typeof inputSchema>;

const count = z.number().int().min(0);
const groupSchema = z.strictObject({
  packageId: toolUuid,
  wineId: toolUuid,
  wine: z.string(),
  locationId: toolUuid,
  place: z.string(),
  sealedPackages: count,
  openBottles: count,
  openRemainingMl: count,
  evidenceIds: z.array(z.string()).min(1),
});
export type StockGroup = z.infer<typeof groupSchema>;

const outputSchema = z.strictObject({
  asOf: isoTime,
  groups: z.array(groupSchema),
  /** Present only when every group is shown: a partial total is never returned. */
  totals: z.strictObject({ sealedPackages: count, openBottles: count, openRemainingMl: count, groups: count }).optional(),
});
export type StockOnHandOutput = z.infer<typeof outputSchema>;

export type StockFilter = { packageId?: string; wineId?: string };

/**
 * Groups stock by package at a place. A lot's sealed count already includes its
 * sealed tracked bottles, so on hand is sealed packages plus open bottles, and
 * sealed bottles are never added on top. A tracked bottle with no lot at its
 * place, or more sealed bottles than the lot holds, means the read saw two
 * different moments: the tool refuses instead of clamping.
 */
export function summarizeStock(snapshot: StockSnapshot, filter: StockFilter, cap: number) {
  const matches = (identity: WineIdentity) =>
    (filter.packageId === undefined || identity.packageId === filter.packageId.toLowerCase())
    && (filter.wineId === undefined || identity.wineId === filter.wineId.toLowerCase());
  const slot = (lotId: string, locationId: string) => `${lotId}@${locationId}`;
  const lotSlots = new Map(snapshot.lots.map((lot) => [slot(lot.lotId, lot.locationId), lot]));
  const sealedBySlot = new Map<string, number>();
  const active = snapshot.bottles.filter((bottle) => bottle.status !== "closed");
  for (const bottle of active) {
    const key = slot(bottle.lotId, bottle.locationId);
    if (!lotSlots.has(key)) throw new ToolRefusal("stock_changed", "Stock changed during the read. Ask again.");
    if (bottle.status === "sealed") sealedBySlot.set(key, (sealedBySlot.get(key) ?? 0) + 1);
  }
  for (const [key, sealed] of sealedBySlot) {
    if ((lotSlots.get(key)?.packageCount ?? 0) < sealed) {
      throw new ToolRefusal("stock_changed", "Stock changed during the read. Ask again.");
    }
  }

  const groups = new Map<string, StockGroup & { evidence: EvidenceRef[] }>();
  const group = (identity: WineIdentity, locationId: string, place: string) => {
    const key = `${identity.packageId}@${locationId}`;
    let current = groups.get(key);
    if (!current) {
      current = { packageId: identity.packageId, wineId: identity.wineId, wine: wineLabel(identity), locationId, place,
        sealedPackages: 0, openBottles: 0, openRemainingMl: 0, evidenceIds: [], evidence: [] };
      groups.set(key, current);
    }
    return current;
  };
  const cite = (target: StockGroup & { evidence: EvidenceRef[] }, ref: EvidenceRef) => {
    target.evidence.push(ref);
    target.evidenceIds.push(`${ref.kind}:${ref.id}`);
  };
  for (const lot of snapshot.lots) {
    // A persisted zero balance holds nothing on hand, so it supports no number here.
    if (lot.packageCount === 0 || !matches(lot.identity)) continue;
    const target = group(lot.identity, lot.locationId, lot.locationLabel);
    target.sealedPackages += lot.packageCount;
    cite(target, evidenceRef("stock_lot", slot(lot.lotId, lot.locationId),
      `${lot.packageCount} sealed · ${target.wine} · ${lot.locationLabel}`, snapshot.observedAt));
  }
  for (const bottle of active) {
    if (bottle.status !== "open" || !matches(bottle.identity)) continue;
    const target = group(bottle.identity, bottle.locationId, bottle.locationLabel);
    target.openBottles += 1;
    target.openRemainingMl += bottle.remainingMl;
    cite(target, evidenceRef("bottle", bottle.bottleId,
      `open, ${bottle.remainingMl} of ${bottle.capacityMl} ml · ${target.wine} · ${bottle.locationLabel}`, snapshot.observedAt));
  }

  const sorted = [...groups.values()].sort((a, b) => a.wine.localeCompare(b.wine) || a.place.localeCompare(b.place)
    || a.packageId.localeCompare(b.packageId) || a.locationId.localeCompare(b.locationId));
  const shown = sorted.slice(0, cap);
  const truncated = sorted.length > shown.length;
  // An empty answer is a list with nothing in it, not a zero total without evidence.
  const totals = truncated || shown.length === 0 ? undefined : {
    sealedPackages: shown.reduce((sum, row) => sum + row.sealedPackages, 0),
    openBottles: shown.reduce((sum, row) => sum + row.openBottles, 0),
    openRemainingMl: shown.reduce((sum, row) => sum + row.openRemainingMl, 0),
    groups: shown.length,
  };
  return {
    groups: shown.map(({ evidence: _evidence, ...row }) => row),
    evidence: shown.flatMap((row) => row.evidence),
    totals,
    truncated,
  };
}

export function stockOnHandTool(ports: ToolPorts): AgentTool<StockOnHandInput, StockOnHandOutput> {
  return {
    name: "stock_on_hand",
    description: "What is in stock at this venue right now, by wine and place: sealed packages and open bottles, "
      + "counted from the stock ledger. Filter by packageId or wineId, or leave both out for the whole venue.",
    inputSchema,
    outputSchema,
    requires: [TOOL_CAPABILITIES.catalog],
    effect: "read",
    async run(context, input) {
      const scope = scopeOf(context);
      const snapshot = await ports.stock.readStock(scope);
      assertScoped(scope, [...snapshot.lots, ...snapshot.bottles]);
      const summary = summarizeStock(snapshot, input, rowCap(context));
      return {
        data: { asOf: snapshot.observedAt, groups: summary.groups, ...(summary.totals ? { totals: summary.totals } : {}) },
        evidence: summary.evidence,
        truncated: summary.truncated,
      };
    },
  };
}
