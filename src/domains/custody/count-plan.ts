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
/** Parts of up to 100 in the given order. All lots of one package at one place share a part when they fit in one. */
function planParts(ordered: CountPlan["targets"], packageOf: (key: string) => string): CountPlan["targets"][] {
  const units: CountPlan["targets"][] = []; let previous = "";
  for (const target of ordered) {
    const unit = target.kind === "lot" ? `${packageOf(target.key)}:${target.custodyLocationId}` : target.key;
    if (unit === previous) units[units.length - 1].push(target); else units.push([target]);
    previous = unit;
  }
  const parts: CountPlan["targets"][] = [];
  for (const unit of units) {
    const room = parts.length ? PART_LIMIT - parts[parts.length - 1].length : 0;
    if (unit.length <= room) parts[parts.length - 1].push(...unit);
    else for (let offset = 0; offset < unit.length; offset += PART_LIMIT) parts.push(unit.slice(offset, offset + PART_LIMIT));
  }
  return parts;
}
export function createCountPlan(input: StockWorkspace, uuid: () => string, observedAt: string): CountPlan {
  const data = parseStockWorkspace(input); const prepared = new Set(data.bottles.map(row => row.bottle.lotId));
  const targets: CountPlan["targets"] = data.bottles.map(row => ({ key: `bottle:${row.bottle.bottleId}`, kind: "bottle", bottleId: row.bottle.bottleId,
    lotId: row.bottle.lotId, custodyLocationId: row.custodyLocationId, label: `${row.locationLabel} · ${row.identity.wineName}`,
    quantity: row.bottle.remainingMl, disposition: row.bottle.status === "open" ? "planned" : "excluded",
    reason: row.bottle.status === "open" ? "Open bottle: count remaining ml" : row.bottle.status === "sealed"
      ? "Sealed physical identity: represented by its sealed lot/location balance" : "Closed bottle: excluded from physical count" }));
  targets.push(...data.lots.map(row => ({ key: `lot:${row.lotId}:${row.custodyLocationId}`, kind: "lot" as const, bottleId: null,
    lotId: row.lotId, custodyLocationId: row.custodyLocationId, label: `${row.locationLabel} · ${row.identity.wineName}`, quantity: row.packageCount,
    disposition: !prepared.has(row.lotId) || row.packageCount > 1000 ? "unsupported" as const : "planned" as const,
    reason: !prepared.has(row.lotId) ? "Unprepared stock: prepare physical identities separately before counting"
      : row.packageCount > 1000 ? "Above 1000 packages at this exact place: separate supported work is required"
        : "Sealed lot/location: count whole packages" })));
  const position = new Map<string, WalkPosition>([...data.bottles.map((row): [string, WalkPosition] => [`bottle:${row.bottle.bottleId}`, row]),
    ...data.lots.map((row): [string, WalkPosition] => [`lot:${row.lotId}:${row.custodyLocationId}`, row])]);
  const order = (a: { key: string }, b: { key: string }) => compareWalk(position.get(a.key)!, position.get(b.key)!) || exact(a.key, b.key);
  targets.sort(order);
  const slices: CountPlan["slices"] = [];
  for (const selected of planParts(targets.filter(target => target.disposition === "planned"), key => position.get(key)!.identity.packageId)) {
    slices.push({ index: slices.length, beginOperationKey: uuid(), countOperationKey: uuid(), sessionId: null, status: "planned", reviewed: false,
      selector: exactBeginCountSchema.parse({ version: 2, bottleIds: selected.filter(t => t.kind === "bottle").map(t => t.bottleId),
        lotLocations: selected.filter(t => t.kind === "lot").map(t => ({ lotId: t.lotId, custodyLocationId: t.custodyLocationId })) }) });
  }
  return countPlanSchema.parse({ version: 1, actorUserId: data.actorUserId, scope: data.scope,
    observedAt: data.observation?.completedAt ?? observedAt, targets, slices, currentIndex: 0 });
}
export function countPlanCoverage(plan: CountPlan) {
  const planned = plan.targets.filter(target => target.disposition === "planned").length;
  const unsupported = plan.targets.filter(target => target.disposition === "unsupported").length;
  const excluded = plan.targets.filter(target => target.disposition === "excluded").length;
  const counted = plan.slices.filter(slice => slice.status === "complete").reduce((sum, slice) => sum + countSelectorKeys(slice.selector).length, 0);
  return { observed: plan.targets.length, planned, unsupported, excluded, counted, completeEligibleCoverage: planned > 0 && counted === planned,
    fullVenueCompletion: false as const };
}
