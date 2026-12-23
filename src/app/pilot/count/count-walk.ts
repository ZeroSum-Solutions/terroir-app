import { lineDiffers, type CountLine } from "./count-progress";

/**
 * Pure helpers for walking a venue during a physical count.
 * They only reorder and describe lines; they never change values, reviews or the commit payload.
 */
const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
const KIND_ORDER: Record<CountLine["kind"], number> = { bottle: 0, lot: 1 };
const exact = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export type CountWalkGroup<T extends CountLine = CountLine> = { location: string; lines: T[] };
export type CountWalkPlace = { location: string; total: number; reviewed: number; discrepancies: number; invalid: number };
export type CountWalkDiscrepancy = Pick<CountLine, "key" | "wine" | "location" | "kind" | "expected" | "uneven"> & { observed: number; difference: number };
export type CountWalkSummary = {
  total: number; reviewed: number; remaining: number; invalid: number; discrepancies: number;
  placeBreakdown: CountWalkPlace[]; discrepancyLines: CountWalkDiscrepancy[]; invalidLines: CountLine[]; ready: boolean;
};

/**
 * Place, then wines with nothing expected last, then open bottles before sealed lots, then wine, then the stable line key.
 * The screen draws lines in this order too, so moving to the next line never jumps back.
 * Labels equal to the collator but not identical stay apart, so each exact place forms one group.
 */
export function compareCountWalk(a: CountLine, b: CountLine): number {
  return collator.compare(a.location, b.location) || exact(a.location, b.location)
    || Number(a.nothingExpected ?? false) - Number(b.nothingExpected ?? false)
    || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    || collator.compare(a.wine, b.wine)
    || exact(a.key, b.key);
}

/** A new array in walk order. The input array is never mutated. */
export function orderCountWalk<T extends CountLine>(lines: readonly T[]): T[] {
  return [...lines].sort(compareCountWalk);
}

/** Consecutive places in walk order. Lines are ordered first, so each place appears once. */
export function groupWalkByPlace<T extends CountLine>(lines: readonly T[]): CountWalkGroup<T>[] {
  const groups: CountWalkGroup<T>[] = [];
  for (const line of orderCountWalk(lines)) {
    const last = groups[groups.length - 1];
    if (last && last.location === line.location) last.lines.push(line);
    else groups.push({ location: line.location, lines: [line] });
  }
  return groups;
}

/**
 * The next unreviewed line after `currentKey`, wrapping from the top.
 * Without a known current key it starts from the top. `null` when every line is reviewed.
 */
export function findNextUnreviewed<T extends CountLine>(orderedLines: readonly T[], currentKey?: string | null): T | null {
  const count = orderedLines.length;
  if (count === 0) return null;
  const start = currentKey ? orderedLines.findIndex(line => line.key === currentKey) : -1;
  for (let step = 1; step <= count; step++) {
    const line = orderedLines[(start + step + count) % count];
    if (!line.reviewed) return line;
  }
  return null;
}

function isDiscrepancy(line: CountLine): line is CountLine & { difference: number } {
  return line.difference !== null && lineDiffers(line);
}

/** Whole-cutoff summary. Pass every line of the cutoff, not a filtered view. */
export function summarizeCountWalk(lines: readonly CountLine[]): CountWalkSummary {
  const ordered = orderCountWalk(lines);
  const placeBreakdown = groupWalkByPlace(ordered).map(group => ({
    location: group.location,
    total: group.lines.length,
    reviewed: group.lines.filter(line => line.reviewed).length,
    discrepancies: group.lines.filter(isDiscrepancy).length,
    invalid: group.lines.filter(line => !line.valid).length,
  }));
  const discrepancyLines = ordered.filter(isDiscrepancy).map(line => ({
    key: line.key, wine: line.wine, location: line.location, kind: line.kind,
    expected: line.expected, observed: line.expected + line.difference, difference: line.difference,
    ...(line.uneven ? { uneven: true } : {}),
  }));
  const invalidLines = ordered.filter(line => !line.valid);
  const total = ordered.length;
  const reviewed = ordered.filter(line => line.reviewed).length;
  return {
    total, reviewed, remaining: total - reviewed, invalid: invalidLines.length, discrepancies: discrepancyLines.length,
    placeBreakdown, discrepancyLines, invalidLines, ready: total > 0 && reviewed === total && invalidLines.length === 0,
  };
}

/** Unit text for an amount of one line: ml for open bottles, bottle(s) for sealed lots. */
export function countWalkUnit(kind: CountLine["kind"], amount: number): string {
  return kind === "bottle" ? "ml" : Math.abs(amount) === 1 ? "bottle" : "bottles";
}

/** Signed difference with its unit, for example "+50 ml" or "−2 bottles". */
export function signedCountDifference(kind: CountLine["kind"], difference: number): string {
  const sign = difference > 0 ? "+" : difference < 0 ? "−" : "";
  return `${sign}${Math.abs(difference)} ${countWalkUnit(kind, difference)}`;
}
