import { z } from "zod";

import { scopeOf, type ToolScope } from "./context";
import {
  isoTime, rowCap, STOCK_ADVISORY_NOTE, TOOL_CAPABILITIES, TOOL_EVIDENCE_CEILING, ToolRefusal, toolUuid, TRUNCATED_NOTE, UNSEEN_CHECK_MAX_PLACES,
  type AgentTool, type EvidenceRef,
} from "./contract";
import { evidenceRef, wineLabel } from "./labels";
import { assertScoped, type StockSnapshot, type ToolPorts, type UnseenCount, type WineIdentity } from "./ports";

const inputSchema = z.strictObject({
  packageId: toolUuid.optional().describe("Only this package (a wine in one bottle size)."),
  wineId: toolUuid.optional().describe("Only this wine, in every bottle size."),
});
export type StockOnHandInput = z.infer<typeof inputSchema>;

const count = z.number().int().min(0);
const head = {
  packageId: toolUuid,
  wineId: toolUuid,
  wine: z.string(),
  locationId: toolUuid,
  place: z.string(),
  evidenceIds: z.array(z.string()).min(1),
};
/** Every record of the package at the place is cited: these are the amounts on hand. */
const completeGroupSchema = z.strictObject({
  coverage: z.literal("complete"),
  ...head,
  sealedPackages: count,
  openBottles: count,
  openRemainingMl: count,
});
/**
 * More records than one answer can cite. No field carries an amount on hand:
 * only lower bounds over the cited records, each present only when above
 * zero, and a plain reason.
 */
const partialGroupSchema = z.strictObject({
  coverage: z.literal("partial"),
  ...head,
  sealedPackagesAtLeast: count.min(1).optional(),
  openBottlesAtLeast: count.min(1).optional(),
  reason: z.string(),
});
const groupSchema = z.discriminatedUnion("coverage", [completeGroupSchema, partialGroupSchema]);
export type StockGroup = z.infer<typeof groupSchema>;
type CompleteGroup = z.infer<typeof completeGroupSchema>;

/**
 * What a stock read can see. The stock reader returns stock at ACTIVE places
 * only (its views inner-join `custody_locations`, whose read policy hides an
 * inactive place), so every figure, and every "none", is about active places.
 * A complete count including inactive places needs a reader change.
 */
export const STOCK_COVERAGE_SCOPE = "active_places";
export const ACTIVE_PLACES_NOTE = "Figures cover stock at active places only: a bottle at a place that has been "
  + "switched off is not counted, and bottle_history may still show it. An empty answer means none at active "
  + "places, never none at the venue. uncountedBottles.count is how many tracked bottles in scope this read cannot "
  + "see at other places, never a venue total and never added to the figures; a null count means they could not be "
  + "counted. Its absence does not prove that every place was counted.";

/**
 * Tracked bottles in scope at places the read did not see. Present only when
 * the count is above zero, or null when it could not be counted.
 */
export const uncountedSchema = z.union([z.strictObject({ count: count.min(1) }), z.strictObject({ count: z.null() })]);
export type UncountedBottles = z.infer<typeof uncountedSchema>;

/** The fixed label of the ref that cites the count. */
export const UNCOUNTED_LABEL = "Tracked bottles outside the places this read covers";

/** The uncounted part of an answer, or null when the count found none. */
export function uncountedOf(unseen: UnseenCount): UncountedBottles | null {
  return unseen.count === 0 ? null : { count: unseen.count };
}

/** The ref that cites the count: one per read, apart from every stock record ref, as of the count's own request. */
export function uncountedRef(ports: ToolPorts, scope: ToolScope, wineId: string | undefined): EvidenceRef {
  return evidenceRef("stock_read", `${scope.venueId}:uncounted${wineId === undefined ? "" : `:${wineId.toLowerCase()}`}`,
    UNCOUNTED_LABEL, ports.now().toISOString());
}

const outputSchema = z.strictObject({
  asOf: isoTime,
  /** Always "active_places": what the figures, and an empty answer, cover. */
  coverageScope: z.literal(STOCK_COVERAGE_SCOPE),
  /** Present only when live tracked bottles in scope sit at places the stock read did not see, or could not be counted. */
  uncountedBottles: uncountedSchema.optional(),
  groups: z.array(groupSchema),
  /** Present only when every group is shown in full: a partial total is never returned. */
  totalsAtActivePlaces: z.strictObject({ sealedPackages: count, openBottles: count, openRemainingMl: count, groups: count })
    .optional(),
});
export type StockOnHandOutput = z.infer<typeof outputSchema>;

export type StockFilter = { packageId?: string; wineId?: string };

/** One record's share of a group: the ref that proves it and the numbers it adds. */
type Contribution = { ref: EvidenceRef; sealed: number; open: number; ml: number };
type Draft = { packageId: string; wineId: string; wine: string; locationId: string; place: string;
  identity: WineIdentity; parts: Contribution[] };

/** Fixed text: no count beyond the cited evidence is stated. */
const PARTIAL_REASON = "More records exist than this answer can cite.";

/**
 * A group's numbers, summed from exactly the records it cites. With every
 * record cited they are the amounts on hand; with fewer they are only lower
 * bounds, named so, and a zero bound is left out because it says nothing.
 */
function settle(draft: Draft, cited: Contribution[]): StockGroup & { evidence: EvidenceRef[] } {
  const { identity: _identity, parts, ...place } = draft;
  const sum = (pick: (part: Contribution) => number) => cited.reduce((total, part) => total + pick(part), 0);
  const cites = { evidenceIds: cited.map((part) => `${part.ref.kind}:${part.ref.id}`), evidence: cited.map((part) => part.ref) };
  if (cited.length === parts.length) {
    return { coverage: "complete", ...place, sealedPackages: sum((part) => part.sealed), openBottles: sum((part) => part.open),
      openRemainingMl: sum((part) => part.ml), ...cites };
  }
  const sealed = sum((part) => part.sealed), open = sum((part) => part.open);
  return { coverage: "partial", ...place,
    ...(sealed > 0 ? { sealedPackagesAtLeast: sealed } : {}),
    ...(open > 0 ? { openBottlesAtLeast: open } : {}),
    reason: PARTIAL_REASON,
    ...cites };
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
 * has more records than refs allow, it is shown with coverage `partial`: lower
 * bounds over only the records it cites, never an amount on hand. Anything left out sets `truncated`, and then
 * there are no totals.
 */
export function summarizeStock(snapshot: StockSnapshot, filter: StockFilter, cap: number, refCap: number = TOOL_EVIDENCE_CEILING) {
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
    if (refs + draft.parts.length <= refCap) {
      shown.push(settle(draft, draft.parts));
      refs += draft.parts.length;
      continue;
    }
    if (shown.length === 0) {
      shown.push(settle(draft, draft.parts.slice(0, refCap)));
      partial = true;
    }
    break;
  }
  const truncated = partial || shown.length < sorted.length;
  const complete = shown.filter((row): row is CompleteGroup & { evidence: EvidenceRef[] } => row.coverage === "complete");
  // An empty answer is a list with nothing in it, not a zero total without evidence.
  const totals = truncated || shown.length === 0 || complete.length !== shown.length ? undefined : {
    sealedPackages: complete.reduce((sum, row) => sum + row.sealedPackages, 0),
    openBottles: complete.reduce((sum, row) => sum + row.openBottles, 0),
    openRemainingMl: complete.reduce((sum, row) => sum + row.openRemainingMl, 0),
    groups: complete.length,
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

/**
 * How many live tracked bottles in scope sit at places the snapshot did not
 * see. A package is counted through its wine (from stock, else from the
 * catalog), so other bottle sizes of that wine are counted too. One exact count
 * request; a package with no wine found is not counted. Above
 * `UNSEEN_CHECK_MAX_PLACES` seen places the request is not sent and the count
 * is null. The count is never taken from the snapshot: it is the port's alone.
 */
export async function unseenBottleCount(ports: ToolPorts, scope: ToolScope, snapshot: StockSnapshot,
  filter: StockFilter, activePlaceIds: readonly string[] = []): Promise<{ count: UnseenCount; wineId: string | undefined }> {
  const unseen = await countUnseen(ports, scope, snapshot, filter, activePlaceIds);
  await ports.stock.confirmAccess(scope);
  return unseen;
}

async function countUnseen(ports: ToolPorts, scope: ToolScope, snapshot: StockSnapshot,
  filter: StockFilter, activePlaceIds: readonly string[]): Promise<{ count: UnseenCount; wineId: string | undefined }> {
  let wineId = filter.wineId?.toLowerCase();
  if (wineId === undefined && filter.packageId !== undefined) {
    const packageId = filter.packageId.toLowerCase();
    wineId = [...snapshot.lots, ...snapshot.bottles].find((row) => row.identity.packageId === packageId)?.identity.wineId;
    if (wineId === undefined) {
      const entries = await ports.catalog.readPackage(scope, packageId);
      assertScoped(scope, entries);
      wineId = entries.find((entry) => entry.packageId === packageId)?.wineId;
      if (wineId === undefined) return { count: { count: 0 }, wineId };
    }
  }
  let seen = [...new Set(snapshot.bottles.filter((row) => wineId === undefined || row.identity.wineId === wineId)
    .map((row) => row.locationId))].sort();
  // A bottle moved to a known active place after the stock read is not at a switched-off one.
  const known = [...new Set([...seen, ...activePlaceIds])].sort();
  if (known.length <= UNSEEN_CHECK_MAX_PLACES) seen = known;
  // Too many places for a short request: say they could not be counted, never a clean absence.
  if (seen.length > UNSEEN_CHECK_MAX_PLACES) return { count: { count: null }, wineId };
  return { count: await ports.stock.countUnseenBottles(scope, wineId === undefined ? {} : { wineId }, seen), wineId };
}

/**
 * The stock summary with room for the uncounted ref: when the count is cited
 * and the stock refs fill the ceiling, they are summarized again one fewer.
 */
export function makeRoom(summary: ReturnType<typeof summarizeStock>, snapshot: StockSnapshot, filter: StockFilter, cap: number,
  uncounted: UncountedBottles | null): ReturnType<typeof summarizeStock> {
  if (uncounted === null || summary.evidence.length < TOOL_EVIDENCE_CEILING) return summary;
  return summarizeStock(snapshot, filter, cap, TOOL_EVIDENCE_CEILING - 1);
}

export function stockOnHandTool(ports: ToolPorts): AgentTool<StockOnHandInput, StockOnHandOutput> {
  return {
    name: "stock_on_hand",
    description: "What is in stock at this venue right now, by wine and place: sealed packages and open bottles, "
      + "counted from the stock ledger. Filter by packageId or wineId, or leave both out for the whole venue. "
      + "A group with coverage partial has more records than one answer can cite: its AtLeast figures are lower "
      + "bounds, so never state one as the amount on hand. " + ACTIVE_PLACES_NOTE + " " + STOCK_ADVISORY_NOTE + " " + TRUNCATED_NOTE,
    inputSchema,
    outputSchema,
    requires: [TOOL_CAPABILITIES.viewCatalog],
    effect: "read",
    async run(context, input) {
      const scope = scopeOf(context);
      const snapshot = await ports.stock.readStock(scope);
      assertScoped(scope, [...snapshot.lots, ...snapshot.bottles]);
      // Summarized first, so a snapshot that saw two moments is refused before the count is sent.
      const first = summarizeStock(snapshot, input, rowCap(context));
      const unseen = await unseenBottleCount(ports, scope, snapshot, input);
      const uncounted = uncountedOf(unseen.count);
      const summary = makeRoom(first, snapshot, input, rowCap(context), uncounted);
      return {
        data: { asOf: snapshot.observedAt, coverageScope: STOCK_COVERAGE_SCOPE,
          ...(uncounted ? { uncountedBottles: uncounted } : {}), groups: summary.groups,
          ...(summary.totals ? { totalsAtActivePlaces: summary.totals } : {}) },
        evidence: [...summary.evidence, ...(uncounted ? [uncountedRef(ports, scope, unseen.wineId)] : [])],
        truncated: summary.truncated || uncounted !== null,
        read: summary.groups.length === 0 ? "empty" : "rows",
      };
    },
  };
}
