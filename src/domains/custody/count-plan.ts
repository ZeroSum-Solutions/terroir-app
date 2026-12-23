import { z } from "zod";
import { custodyId, custodyScopeSchema } from "./contract";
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
/** Such bottles are on record, but no line of the plan can stand for them. */
const UNTOTALLED = "Sealed bottles without a sealed lot/location balance";
/** Nothing is there now, and the read that would say whether bottles ever were set up failed. */
const UNCHECKED = "Couldn't check whether this empty delivery was set up before";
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
/**
 * Every line of current stock, in walking order, with whether it can be counted. A sealed bottle is counted through the
 * sealed total of its delivery at its place, and a finished one has nothing to count, so neither gets a line of its own.
 */
function stockUnits(data: StockWorkspace): Unit[] {
  const prepared = new Set([...data.bottles.map(row => row.bottle.lotId),
    // Stock lists live bottles only: a lot whose bottles are all finished, or were counted down to none, is still set up.
    ...data.lots.filter(row => row.materializedCount > 0 || row.setUpBefore).map(row => row.lotId)]);
  const targets: CountPlan["targets"] = data.bottles.filter(row => row.bottle.status === "open").map(row => ({ key: `bottle:${row.bottle.bottleId}`, kind: "bottle",
    bottleId: row.bottle.bottleId, lotId: row.bottle.lotId, custodyLocationId: row.custodyLocationId, label: `${row.locationLabel} · ${row.identity.wineName}`,
    quantity: row.bottle.remainingMl, disposition: "planned", reason: "Open bottle: count remaining ml" }));
  targets.push(...data.lots.map(row => ({ key: `lot:${row.lotId}:${row.custodyLocationId}`, kind: "lot" as const, bottleId: null,
    lotId: row.lotId, custodyLocationId: row.custodyLocationId, label: `${row.locationLabel} · ${row.identity.wineName}`, quantity: row.packageCount,
    disposition: !prepared.has(row.lotId) || row.packageCount > 1000 ? "unsupported" as const : "planned" as const,
    reason: !prepared.has(row.lotId) ? row.setUpBefore === null ? UNCHECKED : "Unprepared stock: prepare physical identities separately before counting"
      : row.packageCount > 1000 ? "Above 1000 packages at this exact place: separate supported work is required"
        : "Sealed lot/location: count whole packages" })));
  const position = new Map<string, WalkPosition>([...data.bottles.map((row): [string, WalkPosition] => [`bottle:${row.bottle.bottleId}`, row]),
    ...data.lots.map((row): [string, WalkPosition] => [`lot:${row.lotId}:${row.custodyLocationId}`, row])]);
  // A sealed bottle whose delivery has no sealed total at its place: nothing else stands for it, so it is named here.
  const untotalled = new Map<string, CountPlan["targets"][number]>();
  for (const row of data.bottles) {
    const key = `lot:${row.bottle.lotId}:${row.custodyLocationId}`;
    if (row.bottle.status !== "sealed" || !untotalled.has(key) && position.has(key)) continue;
    const target = untotalled.get(key);
    if (target) { target.quantity += 1; continue; }
    position.set(key, row);
    untotalled.set(key, { key, kind: "lot", bottleId: null, lotId: row.bottle.lotId, custodyLocationId: row.custodyLocationId,
      label: `${row.locationLabel} · ${row.identity.wineName}`, quantity: 1, disposition: "unsupported", reason: UNTOTALLED });
  }
  return walkUnits([...targets, ...untotalled.values()], position);
}
/**
 * What current stock has that the plan doesn't count or name as left out, and what the plan still has to count that
 * stock no longer has in a form that can be counted; a check that failed is no sign of a change. A line that lost its sealed total is one the plan no longer counts,
 * also when its part was recorded, unless it is still to count and so named already. Parts already recorded or set aside are not looked at again.
 */
export function compareCountPlan(plan: CountPlan, input: StockWorkspace): { added: number; removed: number } {
  const current = stockUnits(parseStockWorkspace(input)).flatMap(unit => unit.targets);
  const saved = new Map(plan.targets.map(target => [target.key, target.disposition])), countable = new Set(current.filter(target => target.disposition === "planned" || target.reason === UNCHECKED).map(target => target.key));
  const waiting = plan.slices.slice(plan.currentIndex).flatMap(slice => countSelectorKeys(slice.selector)), toCount = new Set(waiting);
  const uncounted = (target: CountPlan["targets"][number]) => target.disposition === "planned" ? saved.get(target.key) !== "planned"
    : !saved.has(target.key) || target.reason === UNTOTALLED && saved.get(target.key) === "planned" && !toCount.has(target.key);
  return { added: current.filter(uncounted).length,
    removed: waiting.filter(key => !countable.has(key)).length };
}
export function createCountPlan(input: StockWorkspace, uuid: () => string, observedAt: string): CountPlan {
  const data = parseStockWorkspace(input), units = stockUnits(data);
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
  return { observed: plan.targets.length, planned, unsupported, excluded, counted, completeEligibleCoverage: planned > 0 && counted === planned && !plan.targets.some(target => target.reason === UNTOTALLED),
    fullVenueCompletion: false as const };
}
