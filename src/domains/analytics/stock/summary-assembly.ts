/**
 * Turns the grouped stock summary back into the rows the agent stock tools
 * read, so the tools give the same answers as over the full bottle list.
 *
 * The summary keeps balances and open bottles one per row, and folds sealed and
 * closed bottles into one row per lot, place and status with a real bottle of
 * that group as its representative. The tools use those bottles in only two
 * ways: which places hold a bottle of a wine, and whether a lot's place holds
 * more sealed bottles than the lot has packages (then the read saw two moments
 * and the tool refuses). One representative answers the first. For the second,
 * a sealed group larger than its lot's package count is given one copy more
 * than that count, so the check refuses exactly where it refuses over the full
 * list; any smaller group keeps one copy, which never trips it.
 */

export type SummaryStatus = "sealed" | "open" | "closed";
export type SummaryLot = { lotId: string; locationId: string; packageCount: number };
export type SummaryBottle = { bottleId: string; lotId: string; locationId: string; status: SummaryStatus };
export type SummaryGroup<B extends SummaryBottle> = { bottles: number; representative: B };

const slotOf = (lotId: string, locationId: string) => `${lotId}@${locationId}`;

/** Lots keyed by place; a second balance for one lot at one place is a broken read, as in the full reader. */
export function lotSlots(lots: readonly SummaryLot[]): Map<string, number> {
  const slots = new Map<string, number>();
  for (const lot of lots) {
    const slot = slotOf(lot.lotId, lot.locationId);
    if (slots.has(slot)) throw new Error("stock_cursor_invalid");
    slots.set(slot, lot.packageCount);
  }
  return slots;
}

/** Tracked bottles per lot over every active place, the full reader's `materializedCount`. */
export function materializedByLot<B extends SummaryBottle>(opens: readonly B[], groups: readonly SummaryGroup<B>[]): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (lotId: string, n: number) => counts.set(lotId, (counts.get(lotId) ?? 0) + n);
  for (const bottle of opens) add(bottle.lotId, 1);
  for (const group of groups) add(group.representative.lotId, group.bottles);
  return counts;
}

/** How many copies of a group's representative keep the tools' answers unchanged. */
export function representativeCopies<B extends SummaryBottle>(group: SummaryGroup<B>, slots: ReadonlyMap<string, number>): number {
  if (!Number.isSafeInteger(group.bottles) || group.bottles < 1) throw new Error("stock_cursor_invalid");
  const { status, lotId, locationId } = group.representative;
  if (status === "open") throw new Error("stock_cursor_invalid");
  if (status === "closed") return 1;
  const packages = slots.get(slotOf(lotId, locationId));
  return packages !== undefined && group.bottles > packages ? packages + 1 : 1;
}

/** Open bottles and group representatives, in bottle id order like the full reader's list. */
export function assembleBottles<B extends SummaryBottle>(lots: readonly SummaryLot[], opens: readonly B[],
  groups: readonly SummaryGroup<B>[]): B[] {
  const slots = lotSlots(lots);
  const bottles: B[] = [];
  for (const bottle of opens) {
    if (bottle.status !== "open") throw new Error("stock_cursor_invalid");
    bottles.push(bottle);
  }
  for (const group of groups) {
    const copies = representativeCopies(group, slots);
    for (let n = 0; n < copies; n++) bottles.push(group.representative);
  }
  // Ids are lowercase UUIDs, so code-unit order is the database's uuid order. The sort is stable.
  return bottles.sort((a, b) => (a.bottleId < b.bottleId ? -1 : a.bottleId > b.bottleId ? 1 : 0));
}
