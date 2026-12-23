import { purchasingResponseSchema, purchasingRowSchema, type PurchasingRow, type WindowDays } from "@/domains/analytics/market/history";
import type { PurchasingFigures } from "./purchasing-api";

/** Synthetic answers, each passed through the real contract so a change to it breaks the tests. */
export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const USER = id(1), BUSINESS = id(3), VENUE = id(4), OTHER_VENUE = id(5);
export const END = "2026-12-01T12:00:00.000Z";
const start = (days: number) => new Date(Date.parse(END) - days * 86_400_000).toISOString();

type Overrides = Partial<Omit<PurchasingRow, "evidence">> & { evidence?: Partial<PurchasingRow["evidence"]> };

export function row(n: number, { evidence, ...overrides }: Overrides = {}, days: WindowDays = 28): PurchasingRow {
  return purchasingRowSchema.parse({
    packageId: id(200 + n), wineId: id(500 + n), producerName: "Producer", wineName: `Wine ${n}`, vintageKind: "year", vintageYear: 2020, volumeMl: 750,
    windowStart: start(days), windowEnd: END, asOf: END, firstReceivedAt: start(60),
    usageMl: 2800, wasteMl: 0, countAdjustmentMl: 0, averageDaily: { ml: 100, overDays: days },
    onHand: { state: "known", ml: 1250, sealedPackages: 1, openMl: 500 }, daysOfSupply: { state: "known", days: 12.5 },
    evidence: { pours: 19, wastes: 0, undone: 0, countAdjustments: 0, receipts: 2, ...evidence },
    ...overrides,
  });
}

const envelope = (days: WindowDays, venueId: string, actorUserId: string) => ({
  actorUserId, scope: { actorId: id(2), tenantId: BUSINESS, venueId },
  context: { businessName: "Business", venueName: venueId === VENUE ? "Main room" : "Other room" },
  window: { days, start: start(days), end: END }, asOf: END,
});

export function figures(rows: PurchasingRow[], options: { days?: WindowDays; venueId?: string; actorUserId?: string; historyStart?: string | null } = {}): PurchasingFigures {
  const { days = 28, venueId = VENUE, actorUserId = USER, historyStart = start(60) } = options;
  return purchasingResponseSchema.parse({ ...envelope(days, venueId, actorUserId), status: "available", historyStart, rows }) as PurchasingFigures;
}

export function withheld(reason: "too_much_history" | "records_changed", message: string, days: WindowDays = 28) {
  return purchasingResponseSchema.parse({ ...envelope(days, VENUE, USER), status: "unavailable", reason, message });
}

export const NONE = { state: "known", ml: 0, sealedPackages: 0, openMl: 0 } as const;
export const point = (amountMinor: string, n: number, currency = "USD") => ({ amountMinor, currency, receiptId: id(300 + n), receivedAt: start(10 * n) });
