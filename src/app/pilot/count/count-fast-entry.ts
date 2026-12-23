/**
 * Pure helpers for fast count entry. Every result is a base-10 whole-number string inside the
 * line's allowed range, so a tap can never produce a value the count form would reject.
 */
const WHOLE = /^[0-9]{1,10}$/;

/** The whole number in `value`, or null when it is empty or not a whole count. */
export function parseWholeCount(value: string): number | null {
  if (!WHOLE.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function safeLimit(limit: number): number {
  return Number.isSafeInteger(limit) && limit > 0 ? limit : 0;
}

function clamp(value: number, max: number): number {
  return Math.min(max, Math.max(0, value));
}

/** Steps a sealed-package count by `delta`, clamped to [0, max]. Empty or invalid text counts from 0. */
export function stepSealedCount(currentValue: string, delta: number, max: number): string {
  const limit = safeLimit(max);
  const step = Number.isSafeInteger(delta) ? delta : 0;
  const base = parseWholeCount(currentValue);
  if (base === null) return step < 0 ? "0" : String(clamp(step, limit));
  return String(clamp(base + step, limit));
}

/** Whether a step changes the count by exactly what its label says. One that would pass zero or the limit doesn't. */
export function sealedStepFits(currentValue: string, delta: number, max: number): boolean {
  const next = (parseWholeCount(currentValue) ?? 0) + delta;
  return next >= 0 && next <= safeLimit(max);
}

/** Whole ml for a fraction of the bottle: round(capacity × numerator ÷ denominator), clamped to [0, capacity]. */
export function partialBottleMl(numerator: number, denominator: number, capacityMl: number): string {
  const capacity = safeLimit(capacityMl);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) return "0";
  const ml = Math.round((capacity * numerator) / denominator);
  return String(Number.isFinite(ml) ? clamp(ml, capacity) : 0);
}

/** The eleven tenth marks of a bottle, from empty to full, in whole ml. */
export function bottleTenthMarks(capacityMl: number): number[] {
  return Array.from({ length: 11 }, (_, tenth) => Number(partialBottleMl(tenth, 10, capacityMl)));
}

/**
 * Moves an open-bottle value to the next tenth mark up or down, `deltaTenths` marks at a time.
 * A value between marks moves to the nearest mark in that direction. Empty or invalid text counts from 0.
 */
export function stepBottleTenths(currentValue: string, deltaTenths: number, capacityMl: number): string {
  const marks = bottleTenthMarks(capacityMl);
  const steps = Number.isSafeInteger(deltaTenths) ? deltaTenths : 0;
  const base = parseWholeCount(currentValue);
  if (base === null && steps < 0) return "0";
  let value = base ?? 0;
  for (let index = 0; index < Math.abs(steps); index++) {
    value = steps > 0
      ? marks.find(mark => mark > value) ?? marks[10]
      : [...marks].reverse().find(mark => mark < value) ?? 0;
  }
  return String(clamp(value, marks[10]));
}

export type BottlePreset = { label: string; numerator: number; denominator: number };

/** Quick fills for an open bottle, from empty to full. */
export const BOTTLE_PRESETS: readonly BottlePreset[] = [
  { label: "Empty", numerator: 0, denominator: 10 },
  { label: "1/4", numerator: 1, denominator: 4 },
  { label: "1/2", numerator: 1, denominator: 2 },
  { label: "3/4", numerator: 3, denominator: 4 },
  { label: "Full", numerator: 10, denominator: 10 },
];

/** Sealed-package steps; `Set 0` is a separate explicit zero. */
export const SEALED_STEPS: readonly number[] = [-1, 1, 6, 12];

export type RecentCountEntry = { key: string; wine: string; place: string; value: string; unit: "ml" | "pkg"; tail?: string };

/** Newest first, one entry per line key, at most `limit` entries. Returns a new array. */
export function recordRecentCountEntry(entries: readonly RecentCountEntry[], next: RecentCountEntry, limit = 5): RecentCountEntry[] {
  const keep = Number.isSafeInteger(limit) && limit > 0 ? limit : 0;
  return [next, ...entries.filter(entry => entry.key !== next.key)].slice(0, keep);
}

/** Visible value of a recent entry, such as `375 ml` or `6 sealed`. */
export function recentEntryValue(entry: Pick<RecentCountEntry, "value" | "unit">): string {
  return entry.value === "" ? "no number" : `${entry.value} ${entry.unit === "pkg" ? "sealed" : entry.unit}`;
}
