import { z } from "zod";
import { custodyId, custodyScopeSchema } from "./contract";
import { countPlanSchema, type CountPlan } from "./count-plan";
import type { RecoveryStorage } from "./physical-recovery";

/**
 * How a count plan is written on the device. A plan of ordinary size keeps the format every version of the app reads.
 * A larger one names each wine, place and delivery once and keeps the ids of a part with its lines: written in full, ten
 * thousand lines take the whole space a browser gives a site.
 */
const FULL_FORMAT_TARGETS = 500;
const index = z.number().int().nonnegative();
const target = z.tuple([z.enum(["planned", "excluded", "unsupported"]), custodyId.nullable(), index, index, index, index, index, index.nullable()]);
const compactSchema = z.strictObject({ version: z.literal(2), actorUserId: custodyId, scope: custodyScopeSchema, observedAt: z.string(),
  currentIndex: index, lots: z.array(custodyId), places: z.array(custodyId), labels: z.array(z.string()), reasons: z.array(z.string()),
  targets: z.array(target), slices: z.array(z.tuple([custodyId, custodyId, custodyId.nullable(), z.string(), z.boolean()])) });

/** Each distinct value once, in the order first seen. */
function listed() {
  const at = new Map<string, number>();
  return { of(value: string) { if (!at.has(value)) at.set(value, at.size); return at.get(value)!; }, values: () => [...at.keys()] };
}
function compact(plan: CountPlan): string {
  const lots = listed(), places = listed(), labels = listed(), reasons = listed();
  const parts = new Map(plan.slices.flatMap(slice => [...slice.selector.bottleIds.map((id): [string, number] => [`bottle:${id}`, slice.index]),
    ...slice.selector.lotLocations.map((pair): [string, number] => [`lot:${pair.lotId}:${pair.custodyLocationId}`, slice.index])]));
  const targets = plan.targets.map((row): z.infer<typeof target> => [row.disposition, row.bottleId, lots.of(row.lotId), places.of(row.custodyLocationId),
    labels.of(row.label), row.quantity, reasons.of(row.reason), parts.get(row.key) ?? null]);
  return JSON.stringify({ version: 2, actorUserId: plan.actorUserId, scope: plan.scope, observedAt: plan.observedAt, currentIndex: plan.currentIndex,
    lots: lots.values(), places: places.values(), labels: labels.values(), reasons: reasons.values(), targets,
    slices: plan.slices.map(slice => [slice.beginOperationKey, slice.countOperationKey, slice.sessionId, slice.status, slice.reviewed]) });
}
function expand(value: unknown): unknown {
  const saved = compactSchema.parse(value);
  const targets = saved.targets.map(([disposition, bottleId, lot, place, label, quantity, reason, part]) => ({ part, row: {
    key: bottleId === null ? `lot:${saved.lots[lot]}:${saved.places[place]}` : `bottle:${bottleId}`, kind: bottleId === null ? "lot" : "bottle", bottleId,
    lotId: saved.lots[lot], custodyLocationId: saved.places[place], label: saved.labels[label], quantity, disposition, reason: saved.reasons[reason] } }));
  const selectors = saved.slices.map(() => ({ version: 2, bottleIds: [] as string[], lotLocations: [] as { lotId: string; custodyLocationId: string }[] }));
  for (const { part, row } of targets) {
    if (part === null) continue;
    if (row.bottleId === null) selectors[part].lotLocations.push({ lotId: row.lotId, custodyLocationId: row.custodyLocationId });
    else selectors[part].bottleIds.push(row.bottleId);
  }
  return { version: 1, actorUserId: saved.actorUserId, scope: saved.scope, observedAt: saved.observedAt, targets: targets.map(({ row }) => row),
    slices: saved.slices.map(([beginOperationKey, countOperationKey, sessionId, status, reviewed], at) => ({ index: at, selector: selectors[at],
      beginOperationKey, countOperationKey, sessionId, status, reviewed })), currentIndex: saved.currentIndex };
}

export function parseCountPlan(raw: string): CountPlan {
  const value: unknown = JSON.parse(raw);
  return countPlanSchema.parse(typeof value === "object" && value !== null && "version" in value && value.version === 2 ? expand(value) : value);
}
export function serializeCountPlan(plan: CountPlan): string {
  const full = JSON.stringify(plan);
  if (plan.targets.length <= FULL_FORMAT_TARGETS) return full;
  const short = compact(plan);
  // The short form is used only when it reads back as exactly this plan.
  return JSON.stringify(parseCountPlan(short)) === full ? short : full;
}

/** Keys on this device that start with `prefix`. Empty when the storage can't list its keys. */
export function storedKeys(storage: RecoveryStorage, prefix: string): string[] {
  const { length, key } = storage as Partial<Storage>;
  if (typeof length !== "number" || typeof key !== "function") return [];
  return Array.from({ length }, (_, at) => key.call(storage, at)).filter((name): name is string => name?.startsWith(prefix) ?? false);
}

/** Finished plans kept for reference, the newest `keep` of them. Older ones go, so new counts always have room. */
export function pruneCountPlanArchives(storage: RecoveryStorage, planKey: string, keep: number): void {
  const archives = storedKeys(storage, `${planKey}:archive:`).map(name => {
    let at = "";
    try { at = parseCountPlan(storage.getItem(name) ?? "").observedAt; } catch { /* One that can't be read counts as the oldest. */ }
    return { name, at: Date.parse(at) || 0 };
  });
  for (const { name } of archives.sort((a, b) => b.at - a.at).slice(keep)) storage.removeItem(name);
}

/** The browser has no room left on this device, whatever the page wanted to save. */
export function isDeviceFull(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error && (error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED");
}
/** Finished plans are only kept for reference, so on a full device they go before something a count needs is refused. */
export function savingRoom<T>(storage: RecoveryStorage, planKey: string, write: () => T): T {
  try { return write(); }
  catch (error) {
    if (!isDeviceFull(error)) throw error;
    pruneCountPlanArchives(storage, planKey, 0); return write();
  }
}
