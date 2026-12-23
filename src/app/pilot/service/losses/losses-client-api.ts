import { sameScope, type CustodyScope } from "@/domains/custody/contract";
import { lossesRangeSchema, lossesSchema, type Losses } from "@/domains/custody/losses";
import { readFetch } from "@/lib/pilot/read-fetch";
import { micros } from "@/domains/pilot/reconciliation/contract";
import { scopeQuery } from "../physical-client-api";

/** Two calendar days, both included, as a date field gives them: "2026-12-22". */
export type LossDays = Readonly<{ first: string; last: string }>;
export type LossesLoad = { kind: "loaded"; losses: Losses; at: string } | { kind: "denied" | "offline" | "failed" };

const pad = (value: number) => String(value).padStart(2, "0");
export function dayText(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
/** The last `count` days up to and including today. */
export function lastDays(count: number, now: Date = new Date()): LossDays {
  return { first: dayText(new Date(now.getFullYear(), now.getMonth(), now.getDate() - count + 1)), last: dayText(now) };
}
/** Midnight at the start of that day on this device, moved on by whole days. Null when it isn't a real date. */
function midnight(day: string, plusDays = 0): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const [year, month, date] = match.slice(1).map(Number), start = new Date(year, month - 1, date);
  return dayText(start) === day ? new Date(year, month - 1, date + plusDays) : null;
}
/** Whole days, both included. One fewer than the read's 400, because a clock change can add an hour to the period. */
export const MAX_LOSS_DAYS = 399;
/** The read includes its start and not its end, so it ends at the midnight after the last day. Null for a range it refuses. */
export function rangeOf({ first, last }: LossDays): { from: string; to: string } | null {
  const from = midnight(first), to = midnight(last, 1);
  if (!from || !to || Math.round((to.getTime() - from.getTime()) / 86_400_000) > MAX_LOSS_DAYS) return null;
  const range = { from: from.toISOString(), to: to.toISOString() };
  return lossesRangeSchema.safeParse(range).success ? range : null;
}

export async function loadLosses(actorUserId: string, scope: CustodyScope, range: { from: string; to: string }, signal: AbortSignal): Promise<LossesLoad> {
  try {
    const query = `${scopeQuery({ businessId: scope.tenantId, venueId: scope.venueId })}&from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`;
    const response = await readFetch(`/api/pilot/service/losses${query}`, { cache: "no-store", signal });
    if (response.status === 401 || response.status === 403) return { kind: "denied" };
    if (!response.ok) return { kind: "failed" };
    const parsed = lossesSchema.safeParse(await response.json());
    if (!parsed.success || parsed.data.actorUserId !== actorUserId || !sameScope(parsed.data.scope, scope)
      || micros(parsed.data.from) !== micros(range.from) || micros(parsed.data.to) !== micros(range.to)) return { kind: "failed" };
    return { kind: "loaded", losses: parsed.data, at: new Date().toISOString() };
  } catch { return { kind: typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "failed" }; }
}
