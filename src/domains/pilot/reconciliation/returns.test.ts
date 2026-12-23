import { describe, expect, it } from "vitest";
import type { ReconciliationInput } from "./contract";
import { reconcile } from "./index";
import { chain, early, id, link, only, pour, refund, sale, shift, undo } from "./fixtures.test-helper";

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

  it("never explains two counts with one sale, whatever was poured, matched and taken back", () => {
    let seed = 7, both = 0;
    const next = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    const minute = (n: number) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
    // Minutes since the first opening: the first count is 6 hours later, the second 30.
    const when = (minutes: number) => { const total = 720 + minutes; return onDay(1 + Math.floor(total / 1440), minute(total % 1440)); };
    for (let round = 0; round < 1_000; round += 1) {
      const sales = Array.from({ length: 4 }, (_, n) => ({ n, at: 1 + next(350) }));
      const refunds = [refunded(70, when(100 + next(259))), refunded(71, when(361 + next(1_400)))];
      const events: ReconciliationInput["events"] = [], links: ReconciliationInput["links"] = [];
      for (const { n, at } of sales) {
        if (next(3) === 0) continue;
        const poured = at + next(1_200), linked = poured + next(400);
        events.push({ ...pour, id: id(80 + n), occurredAt: when(poured) });
        links.push({ ...link, id: id(90 + n), observationId: id(60 + n), physicalEventId: id(80 + n), linkedAt: when(linked) });
        if (next(3) === 0) events.push({ ...undo, id: id(100 + n), occurredAt: when(linked + next(300)), reversesEventId: id(80 + n) });
      }
      const windows = chain({ observations: [...sales.map(({ n, at }) => sold(60 + n, when(at))), ...refunds], events, links }, 1500, 1500);
      const used = windows.map(window => only(reconcile(window)).candidates
        .filter(item => item.kind === "void_or_refund" || item.kind === "pour_after_cutoff")
        .flatMap(item => item.evidenceIds).filter(one => sales.some(({ n }) => id(60 + n) === one)));
      expect(used[1].filter(one => used[0].includes(one)), `round ${round}`).toEqual([]);
      if (used[0].length > 0 && used[1].length > 0) both += 1;
    }
    expect(both).toBeGreaterThan(100);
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
