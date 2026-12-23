import { describe, expect, it } from "vitest";
import { micros, type ReconciliationInput } from "./contract";
import { beforeNextCount } from "./deliveries";
import { prepareEvidence } from "./evidence";
import { reconcile } from "./index";
import { pairReturns } from "./returns";
import { chain, early, id, link, only, pour, receipt, refund, reverse, sale, shift, undo } from "./fixtures.test-helper";

type Observation = ReconciliationInput["observations"][number];
const onDay = (day: number, time: string) => `2026-01-0${day}T${time}:00.000000Z`;
const sold = (n: number, at: string, extra: Partial<Observation> = {}): Observation =>
  ({ ...sale, id: id(n), sourceEventId: `line-${n}`, occurredAt: at, recordedAt: at, ...extra });
const refunded = (n: number, at: string, extra: Partial<Observation> = {}): Observation =>
  ({ ...refund, id: id(n), sourceEventId: `line-${n}`, quantityMl: 150, occurredAt: at, recordedAt: at, ...extra });
/** The sale each return is paired with, as [return, sale]. */
const pairs = (input: ReconciliationInput) => only(reconcile(input)).candidates
  .filter(item => item.kind === "void_or_refund" && item.evidenceIds.length === 2)
  .map(item => item.evidenceIds);

describe("a sale is given back once across adjacent counts", () => {
  const older = sold(60, onDay(1, "13:00")), newer = sold(61, onDay(1, "14:00"));
  const first = refunded(70, onDay(1, "15:00")), second = refunded(71, onDay(2, "10:00"));
  const poured = { ...pour, occurredAt: onDay(1, "15:30") };
  const linkedLater = { ...link, observationId: newer.id, linkedAt: onDay(1, "16:00") };

  it("does not offer the sale again when a match made after the first refund changed its pairing", () => {
    const [night, next] = chain({
      observations: [older, newer, first, second], events: [poured], links: [linkedLater],
    }, 1350, 1500);
    expect(pairs(night)).toEqual([[older.id, first.id]]);
    expect(pairs(next)).toEqual([]);
    expect(only(reconcile(next)).unexplainedMl).toBe(150);
  });

  it("does not offer it again when the match was undone before the first count", () => {
    const undone = { ...undo, occurredAt: onDay(1, "17:00") };
    const [night, next] = chain({
      observations: [older, newer, { ...first, occurredAt: onDay(1, "16:30") }, second],
      events: [poured, undone], links: [linkedLater],
    }, 1350, 1500);
    expect(pairs(night)).toEqual([[newer.id, first.id]]);
    expect(pairs(next)).toEqual([]);
  });

  it("uses up one sale, not every sale, when nothing changed after the first refund", () => {
    const [night, next] = chain({ observations: [older, newer, first, second] }, 1350, 1500);
    expect(pairs(night)).toEqual([[newer.id, first.id]]);
    expect(pairs(next)).toEqual([[older.id, second.id]]);
  });

  it("uses up one sale when the newest one was matched before the first refund", () => {
    const third = sold(62, onDay(1, "12:30"));
    const [night, next] = chain({
      observations: [older, newer, third, { ...first, occurredAt: onDay(1, "16:30") }, second],
      events: [poured], links: [linkedLater],
    }, 1350, 1500);
    expect(pairs(night)).toEqual([[older.id, first.id]]);
    expect(pairs(next)).toEqual([[third.id, second.id]]);
  });
});

describe("a sale poured only after the count that a refund came before", () => {
  const older = sold(60, onDay(1, "13:00")), newer = sold(61, onDay(1, "14:00"));
  const first = refunded(70, onDay(1, "15:00")), second = refunded(71, onDay(2, "14:00"));
  const nextDay = { ...pour, occurredAt: onDay(2, "12:00") };
  const match = { ...link, observationId: newer.id, linkedAt: onDay(2, "13:00") };

  it("does not let the refund of the next count use the sale that the first refund used", () => {
    const [night, next] = chain({ observations: [older, newer, first, second], events: [nextDay], links: [match] }, 1500, 1650);
    expect(only(reconcile(night))).toMatchObject({ varianceMl: 300, unexplainedMl: 0 });
    expect(pairs(night)).toEqual([[older.id, first.id]]);
    expect(pairs(next)).toEqual([]);
    expect(only(reconcile(next))).toMatchObject({ varianceMl: 150, unexplainedMl: 150 });
  });

  it("does not let a refund use a sale whose later pour already explained the count before", () => {
    const late = { ...match, linkedAt: onDay(2, "19:00") };
    const [night, next] = chain({ observations: [newer, second], events: [nextDay], links: [late] }, 1500, 1500);
    expect(only(reconcile(night))).toMatchObject({ varianceMl: 150, unexplainedMl: 0 });
    expect(pairs(next)).toEqual([]);
  });

  it("lets the next refund use a third sale", () => {
    const third = sold(62, onDay(1, "12:30"));
    const [, next] = chain({ observations: [older, newer, third, first, second], events: [nextDay], links: [match] }, 1500, 1500);
    expect(pairs(next)).toEqual([[third.id, second.id]]);
  });
});

/** Adjacent comparisons over one set of records: each count opens the next. `counts` start with the opening one. */
function nights(pool: Partial<ReconciliationInput>, counts: [at: string, ml: number][]) {
  return counts.slice(1).map(([cutoff, ml], n) => {
    const [openingAt, start] = counts[n];
    const following = counts[n + 2];
    const movements = beforeNextCount(pool.movements ?? [], () => (following ? micros(following[0]) : null));
    const input = shift(ml, { ...pool, movements }, { openingAt, cutoff }, { sealedPackageCount: Math.floor(start / 750), openMl: start % 750 });
    input.packages[0].count.sessionId = id(500 + n);
    return only(reconcile(input));
  });
}

describe("three counts in a row", () => {
  const a = sold(60, onDay(1, "10:00")), b = sold(61, onDay(1, "11:00"));
  const first = refunded(70, onDay(1, "14:00")), second = refunded(71, onDay(2, "14:00"));

  it("does not give two refunds one sale when the newest sale was poured between the opening and the first refund", () => {
    const pool = {
      observations: [a, b, first, second], events: [{ ...pour, occurredAt: onDay(1, "13:00") }],
      links: [{ ...link, observationId: b.id, linkedAt: onDay(1, "19:00") }],
    };
    const [day, next] = nights(pool, [[onDay(1, "12:00"), 450], [onDay(1, "18:00"), 600], [onDay(2, "18:00"), 750]]);
    expect(day).toMatchObject({ varianceMl: 150, unexplainedMl: 0 });
    expect(next).toMatchObject({ varianceMl: 150, unexplainedMl: 150 });
  });

  it("does not let a refund use a sale whose later pour explained the first count", () => {
    const pool = {
      observations: [b, second], events: [{ ...pour, occurredAt: onDay(1, "13:00") }],
      links: [{ ...link, observationId: b.id, linkedAt: onDay(2, "19:00") }],
    };
    const [morning, , last] = nights(pool,
      [[onDay(1, "09:00"), 1500], [onDay(1, "12:00"), 1500], [onDay(1, "18:00"), 1350], [onDay(2, "18:00"), 1500]]);
    expect(morning).toMatchObject({ varianceMl: 150, unexplainedMl: 0 });
    expect(last).toMatchObject({ varianceMl: 150, unexplainedMl: 150 });
  });

  it("does not let a refund use a sale whose earlier pour explained the count before, once that pour is undone", () => {
    const pool = {
      observations: [{ ...b, occurredAt: onDay(1, "13:00"), recordedAt: onDay(1, "13:00") }, second],
      events: [{ ...pour, occurredAt: onDay(1, "11:00") }, { ...undo, occurredAt: onDay(2, "10:00") }],
      links: [{ ...link, observationId: b.id, linkedAt: onDay(1, "14:00") }],
    };
    const [day, next] = nights(pool, [[onDay(1, "12:00"), 1350], [onDay(1, "18:00"), 1350], [onDay(2, "18:00"), 1500]]);
    expect(day).toMatchObject({ varianceMl: 150, unexplainedMl: 0 });
    expect(next).toMatchObject({ varianceMl: 150, unexplainedMl: 150 });
  });

  it("never explains more than its own volume with one sale, pour, refund or delivery, over all counts together", () => {
    let seed = 7, busy = 0;
    const next = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    const minute = (n: number) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
    // Minutes since the first opening, at noon. Records start 6 hours before it.
    const when = (minutes: number) => { const total = 720 + minutes; return onDay(1 + Math.floor(total / 1440), minute(total % 1440)); };
    for (let round = 0; round < 4_000; round += 1) {
      const volumes = new Map<string, number>();
      const observations: Observation[] = [], events: ReconciliationInput["events"] = [], links: ReconciliationInput["links"] = [];
      for (let n = 0; n < 5; n += 1) {
        const at = next(1_500) - 360;
        observations.push(sold(60 + n, when(at)));
        volumes.set(id(60 + n), 150);
        if (next(3) === 0) continue;
        const poured = Math.max(-360, at + next(2_400) - 600), linked = Math.max(at, poured) + next(900);
        events.push({ ...pour, id: id(80 + n), occurredAt: when(poured) });
        volumes.set(id(80 + n), 150);
        links.push({ ...link, id: id(90 + n), observationId: id(60 + n), physicalEventId: id(80 + n), linkedAt: when(linked) });
        if (next(3) === 0) events.push({ ...undo, id: id(100 + n), occurredAt: when(linked + next(1_500)), reversesEventId: id(80 + n) });
      }
      for (let n = 0; n < 4; n += 1) {
        const quantityMl = next(4) === 0 ? 100 : 150;
        observations.push(refunded(70 + n, when(next(4_600) - 200), { quantityMl }));
        volumes.set(id(70 + n), quantityMl);
      }
      const movements: ReconciliationInput["movements"] = [];
      for (let n = 0; n < 2; n += 1) {
        const at = next(5_500);
        movements.push({ ...receipt, id: id(110 + n), occurredAt: when(at) });
        volumes.set(id(110 + n), 750);
        if (next(4) === 0) movements.push({ ...reverse, id: id(120 + n), reversesMovementId: id(110 + n), occurredAt: when(at + next(1_500)) });
      }
      const cutoffs = [0, 100 + next(500), 800 + next(1_000), 2_000 + next(1_000), 3_100 + next(1_400)];
      let stock = 3_000;
      const counts = cutoffs.map((at): [string, number] => [when(at), stock += next(4) === 0 ? 750 : 150 * (next(6) - 1)]);
      const explained = new Map<string, number>();
      const results = nights({ observations, events, links, movements }, counts);
      for (const { kind, attributedMl, evidenceIds } of results.flatMap(row => row.candidates)) {
        for (const one of evidenceIds) {
          const key = `${one} ${Math.sign(attributedMl)}`, sum = (explained.get(key) ?? 0) + Math.abs(attributedMl);
          explained.set(key, sum);
          if (volumes.has(one)) expect(sum, `round ${round}, ${kind}, ${one}`).toBeLessThanOrEqual(volumes.get(one)!);
        }
      }
      if (results.filter(row => row.candidates.some(item => item.attributedMl > 0)).length > 1) busy += 1;
    }
    expect(busy).toBeGreaterThan(500);
  });
});

describe("a sale whose own record is disputed or incomplete", () => {
  const revision = (n: number, sourceRevision: string) => sold(n, early, { sourceEventId: "line-42", sourceRevision });
  const refunds = [refunded(70, onDay(1, "13:00")), refunded(71, onDay(1, "14:00"))];

  it("stands behind no refund when the till record has two versions from before the opening count", () => {
    const result = reconcile(shift(1800, { observations: [revision(60, "a"), revision(61, "b"), ...refunds] }));
    expect(only(result)).toMatchObject({ varianceMl: 300, unexplainedMl: 300 });
    expect(result.exceptions).toEqual([]);
    const single = reconcile(shift(1800, { observations: [revision(60, "a"), ...refunds] }));
    expect(only(single)).toMatchObject({ varianceMl: 300, unexplainedMl: 150 });
    expect(single.inputSha256).not.toBe(result.inputSha256);
  });

  it("names the versions of a till record once, however many refunds look at them", () => {
    class Counted extends Set<string> {
      added = 0;
      override add(value: string) { this.added += 1; return super.add(value); }
    }
    const versions = Array.from({ length: 20 }, (_, n) => revision(200 + n, `v${n}`));
    const many = Array.from({ length: 10 }, (_, n) => refunded(300 + n, onDay(1, "13:00")));
    const cited = new Counted();
    pairReturns(prepareEvidence(shift(1800, { observations: [...versions, ...many] })), cited);
    expect([cited.size, cited.added]).toEqual([20, 20]);
  });

  it("still lets a refund use an older sale with one version", () => {
    const plain = sold(62, "2026-01-01T10:00:00.000000Z");
    expect(pairs(shift(1650, { observations: [plain, revision(60, "a"), revision(61, "b"), refunds[0]] })))
      .toEqual([[plain.id, refunds[0].id]]);
  });

  it("stands behind no refund when the reader says it cannot, and pins that in the hash", () => {
    const only60 = (extra: Partial<Observation>) => shift(1650, { observations: [sold(60, early, extra), refunds[0]] });
    expect(pairs(only60({}))).toHaveLength(1);
    expect(pairs(only60({ returnable: false }))).toEqual([]);
    const withoutRefund = (extra: Partial<Observation>) => reconcile(shift(1650, { observations: [sold(60, early, extra)] })).inputSha256;
    expect(withoutRefund({ returnable: false })).toBe(withoutRefund({}));
    expect(reconcile(only60({ returnable: false })).inputSha256).not.toBe(reconcile(only60({})).inputSha256);
  });
});

describe("reading only recent sales", () => {
  /** A repeatable sequence, so a failure can be run again. */
  const sequence = (seed: number) => () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;

  it("never offers a pairing that the whole history would not", () => {
    let offered = 0;
    for (let seed = 1; seed <= 200; seed += 1) {
      const next = sequence(seed);
      const times = Array.from({ length: 14 }, (_, n) => {
        const minute = Math.floor(next() * 60);
        return onDay(n < 11 ? 1 : 2, `${String(6 + Math.floor(next() * (n < 11 ? 5 : 2))).padStart(2, "0")}:${String(minute).padStart(2, "0")}`);
      });
      const rows = times.map((time, n) => (next() < 0.6 || n < 3 ? sold(60 + n, time) : refunded(60 + n, time)));
      const from = onDay(1, "08:00");
      const recent = rows.filter((row) => row.occurredAt >= from);
      const old = rows.filter((row) => row.occurredAt < from);
      const [, whole] = chain({ observations: rows }, 1350, 1500);
      // One old sale is known through its till record, and is marked. The rest were never read.
      const known = old.filter((row) => row.financialStatus === "sale").slice(0, 1).map((row) => ({ ...row, returnable: false as const }));
      const [, limited] = chain({ observations: [...recent, ...known] }, 1350, 1500);
      const oldIds = new Set(old.map((row) => row.id));
      const mine = pairs(limited);
      offered += mine.length;
      expect(mine).toEqual(pairs(whole).filter((ids) => !ids.some((one) => oldIds.has(one))));
    }
    expect(offered).toBeGreaterThan(20);
  });
});
