/** Ledger facts the history engine reads. The adapter builds them from verified, venue-scoped rows. */

type EventBase = { id: string; lotId: string; occurredAt: string };
export type BottleEvent = EventBase & {
  kind: "pour" | "waste" | "undo" | "count";
  beforeMl: number;
  afterMl: number;
  reversesEventId: string | null;
};
export type SealedCountEvent = EventBase & { kind: "sealed_count"; beforePackages: number; afterPackages: number };
export type HistoryEvent = BottleEvent | SealedCountEvent;

export type WineIdentity = {
  wineId: string;
  producerName: string;
  wineName: string;
  vintageKind: "unknown" | "non_vintage" | "year";
  vintageYear: number | null;
};

/** One received lot with its immutable receipt lineage. Finished and reversed lots are included. */
export type HistoryLot = {
  lotId: string;
  packageId: string;
  packageVolumeMl: number;
  receiptId: string;
  receiptLineId: string;
  receivedAt: string;
  correctsReceiptId: string | null;
  identity: WineIdentity;
};

export type HistoryStock = {
  sealed: readonly { lotId: string; packageId: string; packageCount: number; packageVolumeMl: number }[];
  open: readonly { lotId: string; packageId: string; remainingMl: number }[];
  /** Lots with a bottle the figures above leave out, such as one at a place or in a stock account that was switched off. */
  unseenLotIds: readonly string[];
};

/** A normalized per-package product cost, in integer minor units as text. */
export type HistoryCost = { receiptId: string; receiptLineId: string; amountMinor: string; currency: string };

export type HistoryFacts = {
  /** Events from the window start on, undo events recorded after the window included. */
  events: readonly HistoryEvent[];
  lots: readonly HistoryLot[];
  reversedReceiptIds: ReadonlySet<string>;
  /** Null when stock could not be read. */
  stock: HistoryStock | null;
  /** Left out when the caller may not see cost. */
  costs?: readonly HistoryCost[];
};
