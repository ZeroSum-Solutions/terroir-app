import { createHash } from "node:crypto";

import type { PhysicalBottle, ServiceCommand } from "@/domains/custody/physical-command";
import type { PosRequest } from "@/domains/pilot/pos/contract";
import type { WineLine } from "@/domains/setup/onboarding-contract";

/**
 * What the large-venue load writes: two made-up businesses, one large and one
 * small. Pure and repeatable: the same run id gives the same commands and the
 * same keys, so a batch that is sent twice is replayed and never doubled.
 * Every name is invented. The first word of a producer names its business, so a
 * row of one that shows up in the other's answer is recognised by its text too.
 */
export type TenantName = "large" | "small";
/** So many deliveries of one line each, with so many packages in the line. */
export type Deliveries = { receipts: number; packages: number };
export type TenantSize = {
  wines: number;
  /** Deliveries whose bottles are tracked one by one, which opening a bottle needs. */
  tracked: Deliveries;
  /** Deliveries kept as sealed packages, as most of a venue's are. A line of another size than the tracked ones, which is how the seed tells them apart. */
  sealed: Deliveries;
  /** Bottles finished by a pour, which the sales screen reads. */
  poured: number;
  /** Bottles finished by recorded waste. See `serviceCommands`. */
  wasted: number;
  /** Bottles opened and left open. */
  open: number;
  /** Sales entered; `matched` of them are linked to a pour. */
  sales: number; matched: number;
};
export type SizeName = "full" | "trial";

const SMALL: TenantSize = { wines: 8, tracked: { receipts: 40, packages: 2 }, sealed: { receipts: 0, packages: 0 }, poured: 30, wasted: 0, open: 4, sales: 20, matched: 10 };
export const SIZES: Readonly<Record<SizeName, Readonly<Record<TenantName, TenantSize>>>> = {
  full: { small: SMALL, large: {
    wines: 120, tracked: { receipts: 250, packages: 50 }, sealed: { receipts: 5_950, packages: 2 },
    poured: 4_000, wasted: 6_400, open: 40, sales: 2_000, matched: 1_000,
  } },
  /** Proves the script end to end in a short time. Never recorded as thresholds. */
  trial: { small: SMALL, large: {
    wines: 20, tracked: { receipts: 20, packages: 12 }, sealed: { receipts: 100, packages: 2 }, poured: 80, wasted: 120, open: 5, sales: 40, matched: 20,
  } },
};

export const receiptCount = ({ tracked, sealed }: TenantSize) => tracked.receipts + sealed.receipts;
/**
 * The most rows the assistant's stock summary can have: one for each lot and
 * its place (a delivery line makes one lot, and an empty lot keeps its row), one
 * for each open bottle, and for each tracked lot one for its sealed and one for
 * its finished bottles. The assistant refuses more than `SUMMARY_MAX_ROWS`.
 */
export const mostSummaryRows = (size: TenantSize) => receiptCount(size) + size.open + 2 * size.tracked.receipts;

/** `bottles` are the tracked ones; `packages` is everything received. */
export type Totals = { receiptLines: number; packages: number; bottles: number; finishedBottles: number; events: number; sales: number; matches: number };
/** What a finished seed must hold: three events for a finished bottle (open, pour or waste, close) and two for an open one. */
export function plannedTotals(size: TenantSize): Totals {
  const finishedBottles = size.poured + size.wasted, bottles = size.tracked.receipts * size.tracked.packages;
  return {
    receiptLines: receiptCount(size), packages: bottles + size.sealed.receipts * size.sealed.packages, bottles, finishedBottles,
    events: finishedBottles * 3 + size.open * 2, sales: size.sales, matches: size.matched,
  };
}

/** A repeatable id: the same run, business, kind and number always give the same one. */
export function loadId(run: string, tenant: TenantName, kind: string, n: number): string {
  const hex = createHash("sha256").update(`${run}:${tenant}:${kind}:${n}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The word that starts every producer, business and sale reference of one business and appears nowhere in the other. */
export const MARKERS: Readonly<Record<TenantName, string>> = { large: "Bramblecourt", small: "Pennywhistle" };
const HILLS = ["Amberfold", "Copperlea", "Dunmarrow", "Elderwick", "Foxmantle", "Gildersend", "Harrowmere", "Ivorydale", "Juniperholt", "Kestrelby", "Larkspinney", "Mossgarth"];
const GROUPS = ["Long Slope", "Old Terrace", "Upper Row", "River Block", "South Bank", "Stone Wall", "First Field", "North Gate", "Quiet Acre", "Orchard Side"];

export const businessName = (tenant: TenantName, run: string) => `${MARKERS[tenant]} Load House ${run}`;
export function wineLines(tenant: TenantName, count: number): WineLine[] {
  if (count < 1 || count > HILLS.length * GROUPS.length) throw new Error(`a load business has 1 to ${HILLS.length * GROUPS.length} wines`);
  return Array.from({ length: count }, (_, n) => ({
    producer: `${MARKERS[tenant]} ${HILLS[n % HILLS.length]}`, wine: GROUPS[Math.floor(n / HILLS.length)],
    vintageKind: "year", vintageYear: 2012 + (n % 10), volumeMl: 750,
  }));
}

export type Scope = { actorId: string; tenantId: string; venueId: string };
export type Listed = { packageId: string; approvalId: string };
export type SeedItem = { key: string; command: Record<string, unknown> };
const pick = <T>(list: readonly T[], n: number): T => list[n % list.length];

/** One receipt line per receipt, spread over the wine list, the tracked ones first; every third carries a cost. */
export function receiptItems(run: string, tenant: TenantName, size: TenantSize, listed: readonly Listed[]): SeedItem[] {
  if (listed.length === 0) throw new Error("the load business has no wines to receive");
  return Array.from({ length: receiptCount(size) }, (_, n) => ({
    key: loadId(run, tenant, "receipt", n),
    command: {
      version: 1, kind: "receive", approval_id: pick(listed, n).approvalId, package_id: pick(listed, n).packageId,
      package_count: String((n < size.tracked.receipts ? size.tracked : size.sealed).packages), source_ref: `${MARKERS[tenant]} delivery ${n + 1}`,
      cost: n % 3 === 0 ? { cost_minor: String(1_500 + (n % 40) * 100), currency: "USD" } : null,
    },
  }));
}

export const materializeItems = (run: string, tenant: TenantName, lotIds: readonly string[]): SeedItem[] =>
  lotIds.map((lotId, n) => ({ key: loadId(run, tenant, "materialize", n), command: { version: 1, lotId } }));

export type SeededBottle = PhysicalBottle & { packageId: string };
type Intent = { kind: "open"; preservationMethod: "argon" } | { kind: "pour"; amountMl: number } | { kind: "waste"; amountMl: number; reason: string } | { kind: "close" };

/** The exact commands of one bottle, each stated against the state the one before it leaves. */
function bottleItems(run: string, tenant: TenantName, scope: Scope, bottle: SeededBottle, ordinal: number, intents: readonly Intent[]): SeedItem[] {
  let { remainingMl, stateVersion, status } = bottle;
  return intents.map((intent, step) => {
    const key = loadId(run, tenant, "service", ordinal * 10 + step);
    const command = {
      version: 1, operationKey: key, ...scope, bottleId: bottle.bottleId, lotId: bottle.lotId, wineId: bottle.wineId,
      capturedCapacityMl: bottle.capturedCapacityMl, expectedVersion: stateVersion, expectedRemainingMl: remainingMl, expectedStatus: status, ...intent,
    } as ServiceCommand;
    stateVersion += 1;
    if (intent.kind === "open") status = "open";
    if (intent.kind === "close") status = "closed";
    if ("amountMl" in intent) remainingMl -= intent.amountMl;
    return { key, command };
  });
}

/**
 * The same bottles, with one of the given wine as the first to be left open. At
 * full size the assistant shows only the first few wines of its answer, so an
 * open bottle of the first wine is what an answer about open bottles must name.
 */
export function leaveOpen(size: TenantSize, bottles: readonly SeededBottle[], packageId: string): SeededBottle[] {
  const at = size.poured + size.wasted, from = bottles.findIndex((bottle) => bottle.packageId === packageId);
  if (from < 0 || at >= bottles.length) throw new Error("the load business has no bottle of its first wine to leave open");
  const order = [...bottles];
  [order[at], order[from]] = [order[from], order[at]];
  return order;
}

/**
 * Opens and finishes bottles, then leaves a few open. One group per bottle, so
 * a batch never splits a bottle. The product stamps an event with the moment it
 * is saved, so every event of a load lands on one day. A sales read that covers a
 * window of days refuses a single day with more than 5,000 pours, which no real
 * venue has: most bottles are therefore finished as recorded waste, which is not
 * a pour. A sales read that takes every event of the venue refuses the full size.
 */
export function serviceGroups(run: string, tenant: TenantName, size: TenantSize, scope: Scope, bottles: readonly SeededBottle[]): SeedItem[][] {
  const { poured, wasted, open } = size;
  if (bottles.length < poured + wasted + open) throw new Error(`the load plan needs ${poured + wasted + open} bottles, the business has ${bottles.length}`);
  return bottles.slice(0, poured + wasted + open).map((bottle, n) => {
    const start: Intent = { kind: "open", preservationMethod: "argon" };
    const all = bottle.capturedCapacityMl;
    const rest: Intent[] = n < poured ? [{ kind: "pour", amountMl: all }, { kind: "close" }]
      : n < poured + wasted ? [{ kind: "waste", amountMl: all, reason: "Load test" }, { kind: "close" }] : [{ kind: "pour", amountMl: 150 }];
    return bottleItems(run, tenant, scope, bottle, n, [start, ...rest]);
  });
}

const DAY_MS = 86_400_000;
type Sale = Extract<PosRequest["command"], { kind: "observe" }>;
/**
 * Sales for the first poured bottles. A sale that will be matched is minutes
 * old, like its pour; the others are spread over the last 30 days.
 */
export function saleItems(run: string, tenant: TenantName, size: TenantSize, bottles: readonly SeededBottle[], now: Date): SeedItem[] {
  return Array.from({ length: size.sales }, (_, n) => {
    const bottle = bottles[n];
    const age = n < size.matched ? 60_000 * (1 + (n % 50)) : Math.floor((30 * DAY_MS * (n - size.matched + 1)) / (size.sales - size.matched));
    const command: Sale = {
      version: 1, kind: "observe", sourceSystem: "manual_pos", sourceEventId: `${MARKERS[tenant]}-${run}-${n + 1}`, sourceRevision: "1",
      packageId: bottle.packageId, quantityMl: bottle.capturedCapacityMl, financialStatus: "sale",
      occurredAt: new Date(now.getTime() - age).toISOString(), sourceRef: `${MARKERS[tenant]} check ${n + 1}`, provenance: "manual",
    };
    return { key: loadId(run, tenant, "sale", n), command };
  });
}

export type Match = { observationId: string; physicalEventId: string };
export const matchItems = (run: string, tenant: TenantName, matches: readonly Match[]): SeedItem[] =>
  matches.map((match, n) => ({ key: loadId(run, tenant, "match", n), command: { version: 1, kind: "link", ...match } }));

/** Whole groups per batch, in order. */
export function batches<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, n) => items.slice(n * size, (n + 1) * size));
}
