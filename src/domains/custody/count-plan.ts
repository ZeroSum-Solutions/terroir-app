import { z } from "zod";
import { custodyId, custodyScopeSchema } from "./contract";
import type { CountDeliveries } from "./count-deliveries";
import { exactBeginCountSchema, countSelectorKeys } from "./count-selector";
import { parseStockWorkspace, type StockIdentity, type StockWorkspace } from "./stock-read";

const PART_LIMIT = 100, MAX_TARGETS = 20000;
// Keeping one wine's lots together can leave parts part-filled, but two neighbours never fit in one, so twice as many are enough.
const MAX_PARTS = 2 * MAX_TARGETS / PART_LIMIT;
const targetSchema = z.strictObject({ key: z.string(), kind: z.enum(["bottle", "lot"]), bottleId: custodyId.nullable(),
  lotId: custodyId, custodyLocationId: custodyId, label: z.string().min(1).max(1000), quantity: z.number().int().nonnegative(),
  disposition: z.enum(["planned", "excluded", "unsupported"]), reason: z.string().min(1).max(300),
}).refine(target => target.key === (target.kind === "bottle" ? `bottle:${target.bottleId}` : `lot:${target.lotId}:${target.custodyLocationId}`)
  && (target.kind === "bottle") === (target.bottleId !== null));
const sliceSchema = z.strictObject({ index: z.number().int().nonnegative(), selector: exactBeginCountSchema,
  beginOperationKey: custodyId, countOperationKey: custodyId, sessionId: custodyId.nullable(),
  status: z.enum(["planned", "active", "complete", "retired", "rejected"]), reviewed: z.boolean(),
});
export const countPlanSchema = z.strictObject({ version: z.literal(1), actorUserId: custodyId, scope: custodyScopeSchema,
  observedAt: z.string().datetime({ offset: true }), targets: z.array(targetSchema).max(MAX_TARGETS),
  slices: z.array(sliceSchema).max(MAX_PARTS), currentIndex: z.number().int().nonnegative(),
}).superRefine((plan, ctx) => {
  const planned = plan.targets.filter(target => target.disposition === "planned").map(target => target.key).sort();
  const selected = plan.slices.flatMap(slice => countSelectorKeys(slice.selector)).sort();
  const operations = plan.slices.flatMap(slice => [slice.beginOperationKey, slice.countOperationKey]);
  if (new Set(plan.targets.map(target => target.key)).size !== plan.targets.length
    || new Set(selected).size !== selected.length || JSON.stringify(planned) !== JSON.stringify(selected)
    || new Set(operations).size !== operations.length || plan.currentIndex > plan.slices.length
    || plan.slices.some((slice, index) => slice.index !== index || index < plan.currentIndex && !["complete", "retired", "rejected"].includes(slice.status)
      || index > plan.currentIndex && slice.status !== "planned" || ["active", "complete", "retired"].includes(slice.status) && slice.sessionId === null)) {
    ctx.addIssue({ code: "custom", message: "Count plan coverage or lifecycle mismatch" });
  }
});
export type CountPlan = z.infer<typeof countPlanSchema>;
type WalkPosition = { locationLabel: string; custodyLocationId: string; identity: StockIdentity };
const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
const exact = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Walking order: place by place, as the count screen lists them, then producer, wine, vintage and size. */
function compareWalk(a: WalkPosition, b: WalkPosition): number {
  const x = a.identity, y = b.identity;
  return collator.compare(a.locationLabel, b.locationLabel) || exact(a.locationLabel, b.locationLabel) || exact(a.custodyLocationId, b.custodyLocationId)
    || collator.compare(x.producerName, y.producerName) || collator.compare(x.wineName, y.wineName)
    || (x.vintageYear ?? 0) - (y.vintageYear ?? 0) || exact(x.vintageKind, y.vintageKind) || x.volumeMl - y.volumeMl || exact(x.packageId, y.packageId);
}
type Unit = { id: string; position: WalkPosition; targets: CountPlan["targets"] };
/**
 * What is counted as one: an open bottle, or every lot of one package at one place. Names are captured per delivery and
 * can be corrected between two, so a unit is built from ids first and takes its position from its lowest target key.
 */
function walkUnits(targets: CountPlan["targets"], position: ReadonlyMap<string, WalkPosition>): Unit[] {
  const units = new Map<string, Unit>();
  for (const target of [...targets].sort((a, b) => exact(a.key, b.key))) {
    const at = position.get(target.key)!, id = target.kind === "lot" ? `lot:${at.identity.packageId}:${target.custodyLocationId}` : target.key;
    const unit = units.get(id);
    if (unit) unit.targets.push(target); else units.set(id, { id, position: at, targets: [target] });
  }
  return [...units.values()].sort((a, b) => compareWalk(a.position, b.position) || exact(a.id, b.id));
}
/** Parts of up to 100 in walking order. A unit is split only when it holds more than one part does. */
function planParts(units: CountPlan["targets"][]): CountPlan["targets"][] {
  const parts: CountPlan["targets"][] = [];
  for (const unit of units) {
    const room = parts.length ? PART_LIMIT - parts[parts.length - 1].length : 0;
    if (unit.length <= room) parts[parts.length - 1].push(...unit);
    else for (let offset = 0; offset < unit.length; offset += PART_LIMIT) parts.push(unit.slice(offset, offset + PART_LIMIT));
  }
  return parts;
}
/** Why a delivery that was taken back or replaced, and holds nothing at a place, isn't counted there. */
export const REVERSED_REASON = "Delivery taken back or replaced: nothing can be counted onto it";
/** `deliveries` is null when it couldn't be read; the server still refuses what can't be counted. */
export function createCountPlan(input: StockWorkspace, uuid: () => string, observedAt: string, deliveries: CountDeliveries | null = null): CountPlan {
  const data = parseStockWorkspace(input); const prepared = new Set([...data.bottles.map(row => row.bottle.lotId),
    // Stock lists live bottles only: a lot whose bottles are all finished, or were counted away, is still set up.
    ...data.lots.filter(row => row.materializedCount > 0 || deliveries?.countedToZero.has(row.lotId)).map(row => row.lotId)]);
  // One that still shows bottles stays, so they can be counted down.
  const leftOut = (row: StockWorkspace["lots"][number]) => row.packageCount === 0 && !!deliveries?.reversed.has(row.lotId);
  const targets: CountPlan["targets"] = data.bottles.map(row => ({ key: `bottle:${row.bottle.bottleId}`, kind: "bottle", bottleId: row.bottle.bottleId,
    lotId: row.bottle.lotId, custodyLocationId: row.custodyLocationId, label: `${row.locationLabel} · ${row.identity.wineName}`,
    quantity: row.bottle.remainingMl, disposition: row.bottle.status === "open" ? "planned" : "excluded",
    reason: row.bottle.status === "open" ? "Open bottle: count remaining ml" : row.bottle.status === "sealed"
      ? "Sealed physical identity: represented by its sealed lot/location balance" : "Closed bottle: excluded from physical count" }));
  targets.push(...data.lots.map(row => ({ key: `lot:${row.lotId}:${row.custodyLocationId}`, kind: "lot" as const, bottleId: null,
    lotId: row.lotId, custodyLocationId: row.custodyLocationId, label: `${row.locationLabel} · ${row.identity.wineName}`, quantity: row.packageCount,
    disposition: leftOut(row) ? "excluded" as const : !prepared.has(row.lotId) || row.packageCount > 1000 ? "unsupported" as const : "planned" as const,
    reason: leftOut(row) ? REVERSED_REASON : !prepared.has(row.lotId) ? "Unprepared stock: prepare physical identities separately before counting"
      : row.packageCount > 1000 ? "Above 1000 packages at this exact place: separate supported work is required"
        : "Sealed lot/location: count whole packages" })));
  const position = new Map<string, WalkPosition>([...data.bottles.map((row): [string, WalkPosition] => [`bottle:${row.bottle.bottleId}`, row]),
    ...data.lots.map((row): [string, WalkPosition] => [`lot:${row.lotId}:${row.custodyLocationId}`, row])]);
  const units = walkUnits(targets, position);
  const slices: CountPlan["slices"] = [];
  for (const selected of planParts(units.map(unit => unit.targets.filter(target => target.disposition === "planned")).filter(unit => unit.length))) {
    slices.push({ index: slices.length, beginOperationKey: uuid(), countOperationKey: uuid(), sessionId: null, status: "planned", reviewed: false,
      selector: exactBeginCountSchema.parse({ version: 2, bottleIds: selected.filter(t => t.kind === "bottle").map(t => t.bottleId),
        lotLocations: selected.filter(t => t.kind === "lot").map(t => ({ lotId: t.lotId, custodyLocationId: t.custodyLocationId })) }) });
  }
  return countPlanSchema.parse({ version: 1, actorUserId: data.actorUserId, scope: data.scope,
    observedAt: data.observation?.completedAt ?? observedAt, targets: units.flatMap(unit => unit.targets), slices, currentIndex: 0 });
}
export function countPlanCoverage(plan: CountPlan) {
  const planned = plan.targets.filter(target => target.disposition === "planned").length;
  const unsupported = plan.targets.filter(target => target.disposition === "unsupported").length;
  const excluded = plan.targets.filter(target => target.disposition === "excluded").length;
  const counted = plan.slices.filter(slice => slice.status === "complete").reduce((sum, slice) => sum + countSelectorKeys(slice.selector).length, 0);
  return { observed: plan.targets.length, planned, unsupported, excluded, counted, completeEligibleCoverage: planned > 0 && counted === planned,
    fullVenueCompletion: false as const };
}
