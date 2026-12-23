import { custodyId } from "@/domains/custody/contract";
import {
  salesLineSchema, salesRequestSchema, SalesSourceError, type SalesLine, type SalesPage, type SalesSource,
} from "@/domains/pilot/sales/source/contract";
import { sourceLineId } from "@/domains/pilot/sales/source/ids";
import { venueClock } from "@/domains/pilot/sales/source/local-time";

/**
 * A pretend till for tests and demos. It invents one evening of sales from a seed and a date, reads no clock and calls
 * nothing. The same options always give the same evening. The wines are made up.
 */
export const SIMULATED_TILL_ITEMS = [
  { itemKey: "sim-101", itemLabel: "Sample White, glass", unit: "glass", price: 1200 },
  { itemKey: "sim-102", itemLabel: "Sample Red, glass", unit: "glass", price: 1400 },
  { itemKey: "sim-103", itemLabel: "Sample Rosé, glass", unit: "glass", price: 1100 },
  { itemKey: "sim-201", itemLabel: "Sample White, bottle", unit: "bottle", price: 5600 },
  { itemKey: "sim-202", itemLabel: "Sample Red, bottle", unit: "bottle", price: 6400 },
] as const;
/** Sold, but on no list above: a screen should ask what it is. */
export const SIMULATED_UNKNOWN_ITEM = { itemKey: "sim-901", itemLabel: "Tonight's special pour", unit: "serving", price: 1500 } as const;

export type SimulatedTillOptions = {
  venueId: string;
  /** Up to 40 characters. It is part of every line id, so two seeds never share one. */
  seed: string;
  /** The date the evening starts, YYYY-MM-DD. */
  serviceDate: string;
  timeZone: string;
  currency?: string;
  pageSize?: number;
};
type Item = (typeof SIMULATED_TILL_ITEMS)[number] | typeof SIMULATED_UNKNOWN_ITEM;

const hash = (value: string) => {
  let state = 2166136261;
  for (let index = 0; index < value.length; index += 1) state = Math.imul(state ^ value.charCodeAt(index), 16777619);
  return state >>> 0;
};
/** A small repeatable number sequence (mulberry32): whole numbers from 0 up to, not including, `below`. */
function dice(seed: string) {
  let state = hash(seed);
  return (below: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
}

function simulateEvening({ venueId, seed, serviceDate, timeZone, currency = "USD" }: SimulatedTillOptions): SalesLine[] {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(serviceDate);
  const clock = venueClock(timeZone);
  if (!day || !clock) throw new Error("The simulated till needs a date (YYYY-MM-DD) and a named time zone.");
  if (seed.length > 40 || /[\u0000-\u001f\u007f-\u009f]/.test(seed)) throw new Error("The simulated till's seed can be up to 40 characters, with no line breaks or tabs.");
  const roll = dice(JSON.stringify([venueId, seed, serviceDate]));
  const glasses = SIMULATED_TILL_ITEMS.filter((item) => item.unit === "glass");
  const bottles = SIMULATED_TILL_ITEMS.filter((item) => item.unit === "bottle");
  const pick = (items: readonly Item[]) => items[roll(items.length)];
  /** Checks run through the evening from 17:30, about eight minutes apart. */
  const at = (check: number) => {
    const minutes = 17 * 60 + 30 + check * 8 + roll(8);
    const time = clock.toUtc({ year: Number(day[1]), month: Number(day[2]), day: Number(day[3]), hour: Math.floor(minutes / 60), minute: minutes % 60, second: roll(60) });
    if (time.kind !== "exact") throw new Error("The simulated evening falls on a date or a clock change it can't use.");
    return time.instant;
  };
  let check = 0;
  // Another seed, zone or currency is another evening, so all three are in the id: its checks must not share ids with this one.
  const ring = (item: Item, change: Partial<SalesLine> = {}): SalesLine => {
    check += 1;
    return salesLineSchema.parse({
      sourceEventId: sourceLineId(`sim-${serviceDate}`, seed, timeZone, currency, String(check), "1"), idOrigin: "source", revision: "r1", revisionSequence: 1,
      itemKey: item.itemKey, itemKeyOrigin: "source", itemLabel: item.itemLabel, quantity: 1, unit: item.unit, status: "sale",
      occurredAt: at(check), unitPrice: { amountMinor: item.price, currency }, ...change,
    });
  };

  const opening = Array.from({ length: 6 + roll(4) }, () => ring(pick(glasses)));
  const two = ring(pick(glasses), { quantity: 2 });
  const sold = Array.from({ length: 2 + roll(2) }, () => ring(pick(bottles)));
  const voided = ring(pick(glasses), { status: "void" });
  const refunded = ring(pick(bottles), { status: "refund" });
  const unknown = ring(SIMULATED_UNKNOWN_ITEM);
  const mistaken = ring(pick(glasses), { quantity: 2 });
  const closing = Array.from({ length: 3 + roll(3) }, () => ring(pick(glasses)));
  // The till sends the corrected check after everything else: the same line, a later revision, one glass and not two.
  const corrected: SalesLine = { ...mistaken, revision: "r2", revisionSequence: 2, quantity: 1 };
  return [...opening, two, ...sold, voided, refunded, unknown, mistaken, ...closing, corrected];
}

/**
 * Pages come in the order the till would send them. When there is more than one page, the first is delivered twice in a
 * row, as a real connector may do after a dropped reply. A cursor only works for the period it was given for.
 */
export function createSimulatedTill(input: SimulatedTillOptions): SalesSource {
  // A copy, so a caller that changes its own object later does not change this till.
  const options = { ...input, venueId: custodyId.parse(input.venueId) };
  const { venueId, pageSize = 5 } = options;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1_000) throw new Error("The page size must be from 1 to 1,000.");
  const evening = simulateEvening(options);
  return {
    async listSales(request): Promise<SalesPage> {
      const parsed = salesRequestSchema.safeParse(request);
      if (!parsed.success) throw new SalesSourceError("invalid_request");
      const { from, to, cursor } = parsed.data;
      if (parsed.data.venueId !== venueId) throw new SalesSourceError("wrong_venue");
      const lines = evening.filter((line) => Date.parse(line.occurredAt) >= Date.parse(from) && Date.parse(line.occurredAt) < Date.parse(to));
      const pages: SalesLine[][] = [];
      for (let start = 0; start < lines.length; start += pageSize) pages.push(lines.slice(start, start + pageSize));
      if (pages.length > 1) pages.splice(1, 0, pages[0]);

      const prefix = `sim-${hash(JSON.stringify([venueId, options.seed, options.serviceDate, options.timeZone, options.currency ?? "USD", pageSize, from, to]))}-`;
      let page = 0;
      if (cursor !== null) {
        const place = cursor.startsWith(prefix) ? cursor.slice(prefix.length) : "";
        page = /^[1-9]\d{0,5}$/.test(place) ? Number(place) : pages.length;
        if (page >= pages.length) throw new SalesSourceError("invalid_cursor");
      }
      return structuredClone({ lines: pages[page] ?? [], nextCursor: page + 1 < pages.length ? `${prefix}${page + 1}` : null });
    },
  };
}
