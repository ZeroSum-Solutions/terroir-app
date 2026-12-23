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
