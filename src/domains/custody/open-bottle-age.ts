import { z } from "zod";

import { historyTimeSchema } from "./bottle-history";
import { custodyId, custodyScopeSchema } from "./contract";

/**
 * How long an open bottle may stand before a person is asked to look at it. It is a prompt to
 * check, never a verdict: how the bottle was preserved is not readable here, so nothing built on
 * this number may say that a wine has gone off.
 */
export const OPEN_BOTTLE_CHECK_DAYS = 3;

const DAY_MS = 86_400_000;

/** `openedAt` is null when no opening is on record for the bottle. That is unknown, not new. */
export type BottleOpening = { bottleId: string; openedAt: string | null };

/** "unknown" never counts as "check": without a recorded opening there is nothing to measure. */
export const openBottleStateSchema = z.enum(["recent", "check", "unknown"]);
export type OpenBottleState = z.infer<typeof openBottleStateSchema>;

/** Whole days since `openedAt`. A clock that reads slightly behind the opening gives 0. */
export function daysOpen(openedAt: string, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - Date.parse(openedAt)) / DAY_MS));
}

/** "check" only once strictly more than `OPEN_BOTTLE_CHECK_DAYS` full days have passed. */
export function openBottleState(openedAt: string | null, now: Date): OpenBottleState {
  if (openedAt === null) return "unknown";
  return now.getTime() - Date.parse(openedAt) > OPEN_BOTTLE_CHECK_DAYS * DAY_MS ? "check" : "recent";
}

/** Longest open first, bottles with no recorded opening last, then by id so the order never moves. */
export function compareOpenings(a: BottleOpening, b: BottleOpening): number {
  if (a.openedAt !== null && b.openedAt !== null) {
    const difference = Date.parse(a.openedAt) - Date.parse(b.openedAt);
    if (difference !== 0) return difference;
  } else if (a.openedAt !== b.openedAt) return a.openedAt === null ? 1 : -1;
  return a.bottleId < b.bottleId ? -1 : a.bottleId > b.bottleId ? 1 : 0;
}

export const openBottleAgesSchema = z.strictObject({
  actorUserId: custodyId,
  scope: custodyScopeSchema,
  checkAfterDays: z.literal(OPEN_BOTTLE_CHECK_DAYS),
  asOf: z.string().datetime({ offset: true }),
  bottles: z.array(z.strictObject({
    bottleId: custodyId, openedAt: historyTimeSchema.nullable(), state: openBottleStateSchema,
  })).max(10_000),
});
export type OpenBottleAges = z.infer<typeof openBottleAgesSchema>;

/** The answer for one venue, longest open first. */
export function openBottleAges(openings: readonly BottleOpening[], now: Date): Pick<OpenBottleAges, "checkAfterDays" | "asOf" | "bottles"> {
  return {
    checkAfterDays: OPEN_BOTTLE_CHECK_DAYS,
    asOf: now.toISOString(),
    bottles: [...openings].sort(compareOpenings).map(({ bottleId, openedAt }) => ({ bottleId, openedAt, state: openBottleState(openedAt, now) })),
  };
}
