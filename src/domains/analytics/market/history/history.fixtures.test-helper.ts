import type { HistoryEvent, HistoryFacts, HistoryLot } from "./facts";
import { historyWindow } from "./history";

/** Synthetic ledger facts. Dates are written as days before the read. */
export const NOW = new Date("2026-12-01T12:00:00.000Z");
export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
export const WINDOW = historyWindow(28, NOW);

export const LOT = id(100), PACKAGE = id(200), RECEIPT = id(300), LINE = id(400), WINE = id(500);

export function lot(overrides: Partial<HistoryLot> = {}): HistoryLot {
  return { lotId: LOT, packageId: PACKAGE, packageVolumeMl: 750, receiptId: RECEIPT, receiptLineId: LINE,
    receivedAt: daysAgo(60), correctsReceiptId: null,
    identity: { wineId: WINE, producerName: "Producer", wineName: "Cuvee", vintageKind: "year", vintageYear: 2020 }, ...overrides };
}

/** Another delivery of the same package, numbered so its ids never clash. */
export const delivery = (n: number, overrides: Partial<HistoryLot> = {}) =>
  lot({ lotId: id(100 + n), receiptId: id(300 + n), receiptLineId: id(400 + n), ...overrides });

let next = 1000;
const eventId = () => id(next++);
type Bottle = Partial<{ id: string; lotId: string }>;

export const pour = (ml: number, days: number, extra: Bottle = {}): HistoryEvent =>
  ({ id: eventId(), lotId: LOT, kind: "pour", occurredAt: daysAgo(days), beforeMl: 750, afterMl: 750 - ml, reversesEventId: null, ...extra });
export const waste = (ml: number, days: number, extra: Bottle = {}): HistoryEvent => ({ ...pour(ml, days, extra), kind: "waste" } as HistoryEvent);
export const undo = (target: HistoryEvent, ml: number, days: number): HistoryEvent =>
  ({ id: eventId(), lotId: target.lotId, kind: "undo", occurredAt: daysAgo(days), beforeMl: 750 - ml, afterMl: 750, reversesEventId: target.id });
export const count = (beforeMl: number, afterMl: number, days: number): HistoryEvent =>
  ({ id: eventId(), lotId: LOT, kind: "count", occurredAt: daysAgo(days), beforeMl, afterMl, reversesEventId: null });
export const sealedCount = (beforePackages: number, afterPackages: number, days: number): HistoryEvent =>
  ({ id: eventId(), lotId: LOT, kind: "sealed_count", occurredAt: daysAgo(days), beforePackages, afterPackages });

export const sealed = (packageCount: number, lotId = LOT) => ({ lotId, packageId: PACKAGE, packageCount, packageVolumeMl: 750 });

export function facts(overrides: Partial<HistoryFacts> = {}): HistoryFacts {
  return { events: [], lots: [lot()], reversedReceiptIds: new Set(), stock: { sealed: [sealed(4)], open: [], unseenLotIds: [] }, ...overrides };
}
