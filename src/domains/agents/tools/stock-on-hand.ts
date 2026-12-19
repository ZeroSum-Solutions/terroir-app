import { z } from "zod";

import { scopeOf } from "./context";
import {
  isoTime, rowCap, TOOL_CAPABILITIES, TOOL_EVIDENCE_CEILING, ToolRefusal, toolUuid, type AgentTool, type EvidenceRef,
} from "./contract";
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
  /** Set when this one group has more records than an answer can cite: its numbers cover only the cited records. */
  partial: z.literal(true).optional(),
});
export type StockGroup = z.infer<typeof groupSchema>;

const outputSchema = z.strictObject({
  asOf: isoTime,
  groups: z.array(groupSchema),
  /** Present only when every group is shown in full: a partial total is never returned. */
  totals: z.strictObject({ sealedPackages: count, openBottles: count, openRemainingMl: count, groups: count }).optional(),
});
export type StockOnHandOutput = z.infer<typeof outputSchema>;

export type StockFilter = { packageId?: string; wineId?: string };

/** One record's share of a group: the ref that proves it and the numbers it adds. */
type Contribution = { ref: EvidenceRef; sealed: number; open: number; ml: number };
type Draft = Omit<StockGroup, "sealedPackages" | "openBottles" | "openRemainingMl" | "evidenceIds" | "partial">
  & { identity: WineIdentity; parts: Contribution[] };

/** A group's numbers, summed from exactly the records it cites. */
function settle(draft: Draft, parts: Contribution[], partial: boolean): StockGroup & { evidence: EvidenceRef[] } {
  const { identity: _identity, parts: _parts, ...head } = draft;
  return { ...head,
    sealedPackages: parts.reduce((sum, part) => sum + part.sealed, 0),
    openBottles: parts.reduce((sum, part) => sum + part.open, 0),
    openRemainingMl: parts.reduce((sum, part) => sum + part.ml, 0),
    evidenceIds: parts.map((part) => `${part.ref.kind}:${part.ref.id}`),
    ...(partial ? { partial: true as const } : {}),
    evidence: parts.map((part) => part.ref) };
}

function checkConsistent(snapshot: StockSnapshot, slot: (lotId: string, locationId: string) => string) {
  const lotSlots = new Map(snapshot.lots.map((lot) => [slot(lot.lotId, lot.locationId), lot]));
  const sealedBySlot = new Map<string, number>();
  for (const bottle of snapshot.bottles) {
    if (bottle.status === "closed") continue;
    const key = slot(bottle.lotId, bottle.locationId);
    if (!lotSlots.has(key)) throw new ToolRefusal("stock_changed", "Stock changed during the read. Ask again.");
    if (bottle.status === "sealed") sealedBySlot.set(key, (sealedBySlot.get(key) ?? 0) + 1);
  }
  for (const [key, sealed] of sealedBySlot) {
    if ((lotSlots.get(key)?.packageCount ?? 0) < sealed) {
      throw new ToolRefusal("stock_changed", "Stock changed during the read. Ask again.");
    }
  }
}

/**
 * Groups stock by package at a place. A lot's sealed count already includes its
 * sealed tracked bottles, so on hand is sealed packages plus open bottles, and
 * sealed bottles are never added on top. A tracked bottle with no lot at its
 * place, or more sealed bottles than the lot holds, means the read saw two
 * different moments: the tool refuses instead of clamping.
 *
 * The answer fits two budgets: `cap` groups and `TOOL_EVIDENCE_CEILING` refs.
 * Whole groups are taken in order while both hold. When even the first group
 * has more records than refs allow, it is shown `partial`, its numbers summed
 * over only the records it cites. Anything left out sets `truncated`, and then
 * there are no totals.
 */
export function summarizeStock(snapshot: StockSnapshot, filter: StockFilter, cap: number) {
  const matches = (identity: WineIdentity) =>
    (filter.packageId === undefined || identity.packageId === filter.packageId.toLowerCase())
    && (filter.wineId === undefined || identity.wineId === filter.wineId.toLowerCase());
  const slot = (lotId: string, locationId: string) => `${lotId}@${locationId}`;
  checkConsistent(snapshot, slot);

  const drafts = new Map<string, Draft>();
  const add = (identity: WineIdentity, locationId: string, place: string, part: Contribution) => {
    const key = `${identity.packageId}@${locationId}`;
    let draft = drafts.get(key);
    if (!draft) {
      draft = { packageId: identity.packageId, wineId: identity.wineId, wine: wineLabel(identity), locationId, place, identity, parts: [] };
      drafts.set(key, draft);
    }
    draft.parts.push(part);
  };
  for (const lot of snapshot.lots) {
    // A persisted zero balance holds nothing on hand, so it supports no number here.
    if (lot.packageCount === 0 || !matches(lot.identity)) continue;
    const wine = wineLabel(lot.identity);
    add(lot.identity, lot.locationId, lot.locationLabel, { sealed: lot.packageCount, open: 0, ml: 0,
      ref: evidenceRef("stock_lot", slot(lot.lotId, lot.locationId),
        `${lot.packageCount} sealed · ${wine} · ${lot.locationLabel}`, snapshot.observedAt) });
  }
  for (const bottle of snapshot.bottles) {
    if (bottle.status !== "open" || !matches(bottle.identity)) continue;
    add(bottle.identity, bottle.locationId, bottle.locationLabel, { sealed: 0, open: 1, ml: bottle.remainingMl,
      ref: evidenceRef("bottle", bottle.bottleId, `open, ${bottle.remainingMl} of ${bottle.capacityMl} ml · `
        + `${wineLabel(bottle.identity)} · ${bottle.locationLabel}`, snapshot.observedAt) });
  }

  const sorted = [...drafts.values()].sort((a, b) => a.wine.localeCompare(b.wine) || a.place.localeCompare(b.place)
    || a.packageId.localeCompare(b.packageId) || a.locationId.localeCompare(b.locationId));
  const shown: (StockGroup & { evidence: EvidenceRef[] })[] = [];
  let refs = 0;
  let partial = false;
  for (const draft of sorted) {
    if (shown.length >= cap) break;
    if (refs + draft.parts.length <= TOOL_EVIDENCE_CEILING) {
      shown.push(settle(draft, draft.parts, false));
      refs += draft.parts.length;
      continue;
    }
    if (shown.length === 0) {
      shown.push(settle(draft, draft.parts.slice(0, TOOL_EVIDENCE_CEILING), true));
      partial = true;
    }
    break;
  }
  const truncated = partial || shown.length < sorted.length;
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
    /** Every matching package found, shown or not: names only, never counted. */
    identities: sorted.map((draft) => draft.identity),
  };
}

export function stockOnHandTool(ports: ToolPorts): AgentTool<StockOnHandInput, StockOnHandOutput> {
  return {
    name: "stock_on_hand",
    description: "What is in stock at this venue right now, by wine and place: sealed packages and open bottles, "
      + "counted from the stock ledger. Filter by packageId or wineId, or leave both out for the whole venue.",
    inputSchema,
    outputSchema,
    requires: [TOOL_CAPABILITIES.viewCatalog],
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
