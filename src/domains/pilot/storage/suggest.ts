import { STORAGE_ARRANGE_MAX, type Address, type Row, type StorageRead, type StoredBottle } from "./port";
import { folded } from "./rules";

/**
 * Suggests a slot for each loose bottle of a unit's place. A suggestion is only shown: it is saved when the person confirms it, by the
 * `arrange` command. It uses what the storage read returns and nothing else, so it knows no drinking window and no temperature.
 * The same input always gives the same answer: the search has a fixed seed and counts its rounds, never the time.
 */

type InSlot = StorageRead<"unit">["bottles"][number];
export type Place = { bottleId: string; to: Address };
/**
 * How good a set of places is. `placed` counts more than all the rest, then `wine`, then `producer`, then `openings`. Less is better
 * in the last three.
 *   wine      for each wine that gets a slot, how many openings its new bottles reach across and down, and on to the nearest bottle
 *             of that wine that was there before. And two for each bottle that newly lies behind another wine in a deep opening.
 *   producer  the same reach for each producer.
 *   openings  how many openings get a bottle.
 */
export type PlacesScore = { placed: number; wine: number; producer: number; openings: number };
const HIDDEN = 2;
/** Below zero when `one` is better. */
export const compareScores = (one: PlacesScore, other: PlacesScore) =>
  other.placed - one.placed || one.wine - other.wine || one.producer - other.producer || one.openings - other.openings;

type Spot = { row: number; column: number };
type Box = { top: number; bottom: number; left: number; right: number };
/** One opening with room. `there` is the wine in each place of a deep opening, from the front, and null where it is free. */
type Room = Spot & { free: number; pile: boolean; there: (string | null)[] };

/** The same wine, vintage and size, also when it was saved twice. */
const wineOf = ({ producerName, wineName, vintageKind, vintageYear, volumeMl }: StoredBottle) =>
  JSON.stringify([producerName, wineName, vintageKind, vintageYear, volumeMl]);
const producerOf = ({ producerName }: StoredBottle) => folded(producerName).trim();
const spotKey = ({ row, column }: Spot) => `${row}/${column}`;
function grouped<T>(all: readonly T[], keyOf: (one: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const one of all) {
    const [key, group] = [keyOf(one), groups.get(keyOf(one))];
    if (group) group.push(one); else groups.set(key, [one]);
  }
  return groups;
}

function roomsOf(rows: readonly Row[], bottles: readonly InSlot[]): Room[] {
  const inside = grouped(bottles, spotKey);
  return rows.flatMap(({ columns, missing, holds, pile }, index) => Array.from({ length: columns }, (_, at) => at + 1)
    .filter((column) => !missing.includes(column))
    .map((column) => {
      const here = inside.get(spotKey({ row: index + 1, column })) ?? [];
      const there = pile ? [] : Array.from({ length: holds }, (_, at) => {
        const one = here.find(({ place }) => place === at + 1);
        return one ? wineOf(one.bottle) : null;
      });
      return { row: index + 1, column, pile, there, free: pile ? Math.max(holds - here.length, 0) : there.filter((wine) => wine === null).length };
    }))
    .filter(({ free }) => free > 0);
}

const around = (spots: readonly Spot[]): Box => spots.reduce((box, { row, column }) => ({
  top: Math.min(box.top, row), bottom: Math.max(box.bottom, row), left: Math.min(box.left, column), right: Math.max(box.right, column),
}), { top: Infinity, bottom: -Infinity, left: Infinity, right: -Infinity });
const both = (one: Box, other: Box): Box => ({
  top: Math.min(one.top, other.top), bottom: Math.max(one.bottom, other.bottom), left: Math.min(one.left, other.left), right: Math.max(one.right, other.right),
});
/** How far a box goes, and on to the nearest of the bottles that were there before. */
function reach({ top, bottom, left, right }: Box, before: readonly Spot[]): number {
  let gap = before.length === 0 ? 0 : Infinity;
  for (const { row, column } of before) {
    gap = Math.min(gap, Math.max(top - row, row - bottom, 0) + Math.max(left - column, column - right, 0));
    if (gap === 0) break;
  }
  return bottom - top + right - left + gap;
}
/** How many bottles of a deep opening have another wine somewhere in front of them. */
const hiddenIn = (wines: readonly (string | null)[]) =>
  wines.filter((wine, at) => wine !== null && wines.slice(0, at).some((front) => front !== null && front !== wine)).length;

/** Scores any set of places for loose bottles, wherever it came from. The places must be free ones. */
export function scorePlaces(rows: readonly Row[], bottles: readonly InSlot[], loose: readonly StoredBottle[], places: readonly Place[]): PlacesScore {
  const known = new Map(loose.map((bottle) => [bottle.bottleId, bottle]));
  const put = places.map(({ bottleId, to }) => ({ bottle: known.get(bottleId)!, ...to }));
  const spread = (keyOf: (bottle: StoredBottle) => string) => {
    const before = grouped(bottles, ({ bottle }) => keyOf(bottle));
    return [...grouped(put, ({ bottle }) => keyOf(bottle))].reduce((sum, [key, spots]) => sum + reach(around(spots), before.get(key) ?? []), 0);
  };
  const used = grouped(put, spotKey);
  let hidden = 0;
  for (const { there, ...at } of roomsOf(rows, bottles)) {
    const now = [...there];
    for (const { bottle, place } of used.get(spotKey(at)) ?? []) if (place !== null) now[place - 1] = wineOf(bottle);
    hidden += hiddenIn(now) - hiddenIn(there);
  }
  return { placed: put.length, wine: spread(wineOf) + HIDDEN * hidden, producer: spread(producerOf), openings: used.size };
}

/** The best way to lay these wines in the free places of a deep opening, the front ones first. */
function lay({ there }: Room, wines: readonly string[]): { places: number[]; hidden: number } {
  let best = { places: [] as number[], hidden: Infinity };
  const [now, places] = [[...there], [] as number[]];
  (function next(index: number) {
    if (index === wines.length) {
      const hidden = hiddenIn(now);
      if (hidden < best.hidden) best = { places: [...places], hidden };
      return;
    }
    for (let at = 0; at < now.length; at += 1) {
      if (now[at] !== null) continue;
      now[at] = wines[index];
      places.push(at + 1);
      next(index + 1);
      places.pop();
      now[at] = null;
    }
  })(0);
  return { places: best.places, hidden: best.hidden - hiddenIn(there) };
}

type Wine = { key: string; producer: number; amount: number; before: Spot[] };
/** The wines that go in each room, by their index, once for each bottle. */
type Plan = number[][];
type Boxes = (Box | null)[];

/** Enough of the bottles that were there before to find the nearest one. The final score looks at all of them. */
const NEAREST = 24;
function nearest(before: readonly Spot[], rooms: readonly Room[]): Spot[] {
  const spots = [...grouped(before, spotKey).values()].map(([{ row, column }]) => ({ row, column }));
  if (spots.length <= NEAREST) return spots;
  return spots.map((spot) => ({ spot, far: Math.min(...rooms.map(({ row, column }) => Math.abs(row - spot.row) + Math.abs(column - spot.column))) }))
    .sort((a, b) => a.far - b.far).slice(0, NEAREST).map(({ spot }) => spot);
}

/** Numbers from 0 up to 1 that are the same each time. */
function dice(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}
/** The search stops after so many rounds without a better plan, or after it has looked at so many boxes: a large unit has more in each round. */
const PATIENCE = 1_500;
const WORK = 8_000_000;

/** A first plan, then many small changes to it: a few wines are taken out and put back in the best room there is, one after the other. */
class Search {
  private readonly high: number;
  private readonly wide: number;
  private readonly next = dice(1);
  private readonly wines: Wine[];
  private readonly producers: { wines: number[]; before: Spot[] }[];
  /** How many bottles get a slot, and whether some don't. */
  private readonly total: number;
  private readonly short: boolean;
  /** How many boxes it has looked at. */
  private work = 0;

  constructor(private readonly rooms: readonly Room[], rows: readonly Row[], bottles: readonly InSlot[], loose: readonly StoredBottle[]) {
    [this.high, this.wide] = [rows.length, Math.max(...rows.map(({ columns }) => columns))];
    const names = [...new Set(loose.map(producerOf))];
    const [ofWine, ofProducer] = [grouped(bottles, ({ bottle }) => wineOf(bottle)), grouped(bottles, ({ bottle }) => producerOf(bottle))];
    this.wines = [...grouped(loose, wineOf)].map(([key, same]) => ({
      key, amount: same.length, producer: names.indexOf(producerOf(same[0])), before: nearest(ofWine.get(key) ?? [], rooms),
    }));
    this.producers = names.map((name, index) => ({
      wines: this.wines.flatMap(({ producer }, wine) => (producer === index ? [wine] : [])), before: nearest(ofProducer.get(name) ?? [], rooms),
    }));
    this.total = Math.min(loose.length, STORAGE_ARRANGE_MAX, rooms.reduce((sum, { free }) => sum + free, 0));
    this.short = this.total < loose.length;
  }

  private judge(plan: Plan): { score: PlacesScore; boxes: Boxes } {
    const spots: Spot[][] = this.wines.map(() => []);
    let [hidden, openings, placed] = [0, 0, 0];
    plan.forEach((inside, index) => {
      if (inside.length === 0) return;
      openings += 1;
      placed += inside.length;
      for (const wine of inside) spots[wine].push(this.rooms[index]);
      const { there } = this.rooms[index];
      if (there.length > 1 && !this.alone(index, inside, inside[0])) hidden += lay(this.rooms[index], inside.map((wine) => this.wines[wine].key)).hidden;
    });
    const boxes = spots.map((some) => (some.length === 0 ? null : around(some)));
    const wine = boxes.reduce((sum, box, index) => sum + (box ? reach(box, this.wines[index].before) : 0), HIDDEN * hidden);
    const producer = this.producers.reduce((sum, { wines, before }) => {
      const box = this.together(wines, boxes);
      return sum + (box ? reach(box, before) : 0);
    }, 0);
    return { score: { placed, wine, producer, openings }, boxes };
  }

  /** Whether a deep opening has no other wine than this one. */
  private alone(index: number, inside: readonly number[], wine: number): boolean {
    const { key } = this.wines[wine];
    return inside.every((one) => one === wine) && this.rooms[index].there.every((one) => one === null || one === key);
  }

  /** The box around these wines, or null when none of them has a slot. */
  private together(wines: readonly number[], boxes: Boxes): Box | null {
    let all: Box | null = null;
    for (const wine of wines) {
      const box = boxes[wine];
      if (box) all = all ? both(all, box) : box;
    }
    return all;
  }

  /** Puts `amount` bottles of a wine in the smallest box that has room for them, near its producer and with the least room left over. */
  private insert(plan: Plan, boxes: Boxes, wine: number, amount: number): void {
    const { high, wide, rooms, next } = this;
    const { before, producer } = this.wines[wine];
    const line = wide + 1;
    /** For each corner, the room above it and on its left: all of it, and the part where no other wine is in the same deep opening. */
    const [all, clean] = [new Int32Array((high + 1) * line), new Int32Array((high + 1) * line)];
    const room = rooms.map(({ free, there }, index) => {
      const left = free - plan[index].length;
      return { left, clean: there.length < 2 || this.alone(index, plan[index], wine) ? left : 0 };
    });
    rooms.forEach(({ row, column }, index) => {
      all[row * line + column] = room[index].left;
      clean[row * line + column] = room[index].clean;
    });
    for (let row = 1; row <= high; row += 1) for (let at = row * line + 1; at < (row + 1) * line; at += 1) {
      all[at] += all[at - 1] + all[at - line] - all[at - line - 1];
      clean[at] += clean[at - 1] + clean[at - line] - clean[at - line - 1];
    }
    const family = this.producers[producer];
    const others = this.together(family.wines.filter((one) => one !== wine), boxes);
    let best = { box: null as Box | null, cost: Infinity, away: Infinity, spare: Infinity, luck: 0 };
    // From the smallest box up, until a larger one can't be better any more.
    for (let size = 0; size <= high + wide - 2 && size <= best.cost; size += 1) {
      for (let down = Math.max(0, size - wide + 1); down <= Math.min(size, high - 1); down += 1) {
        this.work += (high - down) * (wide - size + down);
        for (let top = 1; top + down <= high; top += 1) for (let left = 1; left + size - down <= wide; left += 1) {
          const [over, under, across] = [(top - 1) * line + left - 1, (top + down) * line + left - 1, size - down + 1];
          const spare = all[under + across] - all[over + across] - all[under] + all[over] - amount;
          if (spare < 0) continue;
          const least = size + HIDDEN * Math.max(amount - clean[under + across] + clean[over + across] + clean[under] - clean[over], 0);
          if (least > best.cost) continue;
          const box = { top, bottom: top + down, left, right: left + size - down };
          const cost = least - size + reach(box, before);
          if (cost > best.cost) continue;
          const away = reach(others ? both(others, box) : box, family.before);
          const luck = next();
          if ((cost - best.cost || away - best.away || spare - best.spare || luck - best.luck) < 0) best = { box, cost, away, spare, luck };
        }
      }
    }
    const { top, bottom, left, right } = best.box!;
    const inside = rooms.flatMap(({ row, column }, index) => (room[index].left > 0 && row >= top && row <= bottom && column >= left && column <= right ? [index] : []));
    /** Openings of its own first. Then the one that the rest fits in best, or else the one with the most room. */
    const rank = (index: number, rest: number) => (room[index].clean > 0 ? 0 : 1_000) + (room[index].left >= rest ? room[index].left - rest : 500 - room[index].left);
    const spots: Spot[] = [];
    for (let rest = amount; rest > 0;) {
      const index = inside.reduce((one, other) => (rank(other, rest) < rank(one, rest) ? other : one));
      inside.splice(inside.indexOf(index), 1);
      const put = Math.min(rest, room[index].left);
      plan[index] = [...plan[index], ...Array.from({ length: put }, () => wine)];
      spots.push(rooms[index]);
      rest -= put;
    }
    boxes[wine] = around(spots);
  }

  /**
   * Puts these wines in, in this order. None of them is in the plan yet. When there isn't room for all, some get only a part of their
   * bottles, because two together can be better than six that are spread. Changes `plan` and `boxes`.
   */
  private *refill(plan: Plan, boxes: Boxes, wines: readonly number[]): Generator<void, void> {
    let rest = this.total - plan.reduce((sum, inside) => sum + inside.length, 0);
    const amounts = new Map<number, number>();
    for (const whole of this.short && this.next() < 0.7 ? [false, true] : [true]) for (const wine of wines) {
      const [had, all] = [amounts.get(wine) ?? 0, this.wines[wine].amount];
      const more = Math.min(rest, whole ? all - had : Math.floor(this.next() * (all + 1)));
      amounts.set(wine, had + more);
      rest -= more;
    }
    for (const wine of wines) if (amounts.get(wine)) {
      this.insert(plan, boxes, wine, amounts.get(wine)!);
      yield;
    }
  }

  /** The wines to take out and put back: one, and some that are anywhere, of its producer, or near it. */
  private pick(boxes: Readonly<Boxes>): number[] {
    const { wines, next } = this;
    const first = Math.floor(next() * wines.length);
    const [amount, way, from] = [1 + Math.floor(next() * 4), next(), boxes[first]];
    const rank = (wine: number) => {
      if (way < 0.25) return next();
      if (way < 0.5) return (wines[wine].producer === wines[first].producer ? 0 : 1) + next();
      const box = boxes[wine];
      return box && from ? Math.abs(box.top + box.bottom - from.top - from.bottom) + Math.abs(box.left + box.right - from.left - from.right) + 3 * next() : 0;
    };
    const others = wines.map((_, wine) => ({ wine, rank: rank(wine) })).filter(({ wine }) => wine !== first).sort((a, b) => a.rank - b.rank);
    return [first, ...others.slice(0, amount).map(({ wine }) => wine)];
  }

  /** Stops after each wine that it puts in, so that the page can do something else in between. */
  *run(): Generator<void, Plan> {
    const { wines, rooms, next } = this;
    const all = wines.map((_, wine) => wine);
    let now: Plan = rooms.map(() => []);
    // The producer with the most bottles first, and of each one the wine with the most.
    const size = this.producers.map((producer) => producer.wines.reduce((sum, wine) => sum + wines[wine].amount, 0));
    yield* this.refill(now, all.map(() => null), [...all].sort((a, b) =>
      size[wines[b].producer] - size[wines[a].producer] || wines[a].producer - wines[b].producer || wines[b].amount - wines[a].amount));
    let judged = this.judge(now);
    let best = { plan: now, score: judged.score };
    for (let since = 0; since < PATIENCE && this.work < WORK; since += 1) {
      const picked = this.pick(judged.boxes);
      // When there isn't room for all, some that have bottles without a slot can take the room of others.
      const waiting = this.short ? all.filter((wine) => !picked.includes(wine) && this.partly(now, wine)) : [];
      const out = new Set([...picked, ...Array.from({ length: Math.min(waiting.length, 1 + Math.floor(next() * 3)) }, () => waiting[Math.floor(next() * waiting.length)])]);
      const trial = now.map((inside) => (inside.some((wine) => out.has(wine)) ? inside.filter((wine) => !out.has(wine)) : inside));
      const boxes = judged.boxes.map((box, wine) => (out.has(wine) ? null : box));
      const bySize = next() < 0.5;
      const order = [...out].map((wine) => ({ wine, rank: bySize ? next() / wines[wine].amount : next() })).sort((a, b) => a.rank - b.rank);
      yield* this.refill(trial, boxes, order.map(({ wine }) => wine));
      const then = this.judge(trial);
      // A little worse is fine now and then, because the way to a better plan can go through it.
      if (compareScores(then.score, judged.score) <= 0 || then.score.wine <= best.score.wine + (next() < 0.1 ? 1 : 0)) [now, judged] = [trial, then];
      if (compareScores(then.score, best.score) < 0) [best, since] = [{ plan: trial, score: then.score }, 0];
    }
    return best.plan;
  }

  /** Whether some bottles of this wine have no slot in the plan. */
  private partly(plan: Plan, wine: number): boolean {
    return plan.reduce((sum, inside) => sum + inside.filter((one) => one === wine).length, 0) < this.wines[wine].amount;
  }

  /** Which bottle goes where, by row, column and place. */
  places(plan: Plan, loose: readonly StoredBottle[]): Place[] {
    const left = grouped(loose, wineOf);
    return this.rooms.flatMap((room, index) => {
      const keys = plan[index].map((wine) => this.wines[wine].key);
      const laid = room.pile ? null : lay(room, keys).places;
      return keys.map((key, at) => ({ bottleId: left.get(key)!.shift()!.bottleId, to: { row: room.row, column: room.column, place: laid ? laid[at] : null } }))
        .sort((a, b) => (a.to.place ?? 0) - (b.to.place ?? 0));
    });
  }
}

/** The free slots in order, to the right and then down, with the bottles in the order they came. */
function inOrder(rooms: readonly Room[], loose: readonly StoredBottle[]): Place[] {
  const free = rooms.flatMap(({ row, column, pile, there, free: room }): Address[] => (pile ? Array.from({ length: room }, () => ({ row, column, place: null }))
    : there.flatMap((wine, at) => (wine === null ? [{ row, column, place: at + 1 }] : []))));
  return loose.slice(0, Math.min(free.length, STORAGE_ARRANGE_MAX)).map(({ bottleId }, index) => ({ bottleId, to: free[index] }));
}

function* steps(rows: readonly Row[], bottles: readonly InSlot[], loose: readonly StoredBottle[]): Generator<void, Place[]> {
  const rooms = roomsOf(rows, bottles);
  if (rooms.length === 0 || loose.length === 0) return [];
  const search = new Search(rooms, rows, bottles, loose);
  const [plain, found] = [inOrder(rooms, loose), search.places(yield* search.run(), loose)];
  return compareScores(scorePlaces(rows, bottles, loose, found), scorePlaces(rows, bottles, loose, plain)) <= 0 ? found : plain;
}

/**
 * A free slot for as many of the loose bottles as fit, up to what one `arrange` command takes. Bottles in a slot stay there. By
 * `scorePlaces` it is never worse than filling the free slots in order.
 */
export function suggestPlaces(...about: Parameters<typeof steps>): Place[] {
  const search = steps(...about);
  for (;;) { const { done, value } = search.next(); if (done) return value; }
}

/** How long the search holds the page at a time. */
const TURN_MS = 12;
/** The same answer as `suggestPlaces`, in short turns, so a press or Escape is heard while it runs. Null when `signal` stopped it. */
export async function suggestPlacesInTurns(signal: AbortSignal, ...about: Parameters<typeof steps>): Promise<Place[] | null> {
  const search = steps(...about);
  while (!signal.aborted) {
    const until = performance.now() + TURN_MS;
    do { const { done, value } = search.next(); if (done) return value; } while (performance.now() < until);
    await new Promise((next) => setTimeout(next, 0));
  }
  return null;
}
