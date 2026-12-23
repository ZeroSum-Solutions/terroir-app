import { z } from "zod";
import { custodyId, custodyScopeSchema, wholeMl } from "./contract";
import { stockIdentitySchema } from "./stock-read";
import { micros } from "@/domains/pilot/reconciliation/contract";
import { compReasonSchema, writeOffReasonSchema } from "./write-off";

/** PostgreSQL keeps six fractional digits. More would be cut off here and rounded there, so they are refused. */
const time = z.string().datetime({ offset: true }).refine(value => !/\.\d{7,}/.test(value));
const MAX_DAYS = 400, MAX_WHOLE_ML = 2_147_483_647;
/** From is included, to is not. The database refuses the same ranges (LOSSES_RANGE_INVALID). */
export const lossesRangeSchema = z.strictObject({ from: time, to: time, limit: z.number().int().min(1).max(500).default(200) })
  .refine(({ from, to }) => !Number.isNaN(Date.parse(from)) && !Number.isNaN(Date.parse(to)) && micros(from) < micros(to) && micros(to) - micros(from) <= BigInt(MAX_DAYS) * BigInt(86_400_000_000));
export type LossesRange = z.input<typeof lossesRangeSchema>;

const reasons = [
  { kind: z.literal("write_off"), reason: writeOffReasonSchema },
  /** Waste recorded from an open bottle has free words instead of a reason: they are the entry's note. */
  { kind: z.literal("waste"), reason: z.null() },
  { kind: z.literal("comp"), reason: compReasonSchema },
] as const;
const total = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const totalFields = { entries: total.min(1), wholeBottles: total, amountMl: total };
const entryFields = { eventId: custodyId, bottleId: custodyId, note: z.string().max(1000).nullable(), occurredAt: time,
  amountMl: wholeMl.min(1), wholeBottle: z.boolean(), identity: stockIdentitySchema };
export const lossTotalSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...reasons[0], ...totalFields }), z.strictObject({ ...reasons[1], ...totalFields }), z.strictObject({ ...reasons[2], ...totalFields }),
]);
export const lossEntrySchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...reasons[0], ...entryFields }), z.strictObject({ ...reasons[1], ...entryFields }), z.strictObject({ ...reasons[2], ...entryFields }),
]);
/** No more than that many of the largest bottles hold. Exact beyond what plain numbers can multiply. */
const fits = (amountMl: number, entries: number) => BigInt(amountMl) <= BigInt(entries) * BigInt(MAX_WHOLE_ML);
const groupKey = (row: { kind: string; reason: string | null }) => `${row.kind}:${row.reason ?? ""}`;
export const lossesSchema = z.strictObject({
  version: z.literal(1), actorUserId: custodyId, scope: custodyScopeSchema, from: time, to: time,
  /** Every entry of the period. `entries` holds only the latest ones when `truncated` is true. */
  entryCount: total, totals: z.array(lossTotalSchema), entries: z.array(lossEntrySchema).max(500), truncated: z.boolean(),
}).superRefine((losses, ctx) => {
  const byGroup = new Map(losses.totals.map((row) => [groupKey(row), row]));
  const shown = new Map<string, { entries: number; wholeBottles: number; amountMl: number }>();
  for (const entry of losses.entries) {
    const sum = shown.get(groupKey(entry)) ?? { entries: 0, wholeBottles: 0, amountMl: 0 };
    shown.set(groupKey(entry), { entries: sum.entries + 1, wholeBottles: sum.wholeBottles + Number(entry.wholeBottle), amountMl: sum.amountMl + entry.amountMl });
  }
  const covers = [...shown].every(([key, sum]) => {
    const row = byGroup.get(key);
    if (!row) return false;
    // What isn't listed must still be possible: at least 1 ml each, no more than any bottle holds, and no more full bottles than entries. Nothing left means an exact match.
    const entries = row.entries - sum.entries, whole = row.wholeBottles - sum.wholeBottles, amount = row.amountMl - sum.amountMl;
    return entries === 0 ? whole === 0 && amount === 0 : entries > 0 && whole >= 0 && whole <= entries && amount >= entries && fits(amount, entries);
  });
  const impossible = losses.totals.some(row => row.wholeBottles > row.entries || row.amountMl < row.entries || !fits(row.amountMl, row.entries) || row.kind === "waste" && row.wholeBottles > 0)
    || losses.entries.some(entry => entry.wholeBottle && (entry.kind === "waste" || entry.amountMl !== entry.identity.volumeMl) || entry.amountMl > entry.identity.volumeMl);
  if (!covers || impossible || byGroup.size !== losses.totals.length || (!losses.truncated && shown.size !== byGroup.size)
    || new Set(losses.entries.map((entry) => entry.eventId)).size !== losses.entries.length
    || losses.totals.reduce((sum, row) => sum + row.entries, 0) !== losses.entryCount
    || losses.truncated !== (losses.entries.length < losses.entryCount)
    || losses.entries.some((entry) => micros(entry.occurredAt) < micros(losses.from) || micros(entry.occurredAt) >= micros(losses.to))) {
    ctx.addIssue({ code: "custom", message: "Loss totals do not match their entries" });
  }
});
export type Losses = z.infer<typeof lossesSchema>;
export type LossEntry = z.infer<typeof lossEntrySchema>;
export type LossTotal = z.infer<typeof lossTotalSchema>;
