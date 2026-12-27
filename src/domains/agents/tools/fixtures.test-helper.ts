import type { ToolContext } from "./context";
import { ToolRefusal } from "./contract";
import type {
  BottleRecord, CatalogEntryRow, ReceiptCostRow, ReceiptLineRow, StockBottleRow, StockLotRow, StockSnapshot, ToolPorts, WineIdentity,
} from "./ports";

/** Synthetic ids only: the last block encodes a small number. */
export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const BUSINESS = id(1);
export const VENUE = id(2);
export const OTHER_BUSINESS = id(901);
export const OTHER_VENUE = id(902);
export const NOW = new Date("2026-06-15T12:00:00.000Z");
export const OBSERVED = "2026-06-15T11:59:59.000Z";

type Overrides = {
  capabilities?: string[]; maxRows?: number; canSeeCost?: boolean;
  entity?: ToolContext["screen"]["entity"]; place?: Partial<ToolContext["place"]>;
};

export function context(overrides: Overrides = {}): ToolContext {
  return {
    version: 1,
    actor: { userId: id(10), memberId: id(11), role: "staff", capabilities: overrides.capabilities ?? ["can_view_catalog"], grantRevision: "g1" },
    place: { businessId: BUSINESS, venueId: VENUE, timezone: "UTC", ...overrides.place },
    screen: { route: "/pilot/stock", ...(overrides.entity ? { entity: overrides.entity } : {}) },
    conversation: { id: "conversation-1", turn: 1 },
    limits: { maxToolCalls: 8, maxRows: overrides.maxRows ?? 50, canSeeCost: overrides.canSeeCost ?? false },
    policyRevision: "p1",
  };
}

export function identity(n: number, overrides: Partial<WineIdentity> = {}): WineIdentity {
  return { wineId: id(100 + n), packageId: id(200 + n), producerName: `Producer ${n}`, wineName: `Cuvee ${n}`,
    vintageKind: "year", vintageYear: 2020, volumeMl: 750, ...overrides };
}

export function lot(n: number, place: number, packageCount: number, wine = identity(1), overrides: Partial<StockLotRow> = {}): StockLotRow {
  return { businessId: BUSINESS, venueId: VENUE, lotId: id(300 + n), locationId: id(400 + place),
    locationLabel: `Rack ${place}`, packageCount, identity: wine, ...overrides };
}

export function bottle(n: number, lotN: number, place: number, status: StockBottleRow["status"], remainingMl: number,
  wine = identity(1), overrides: Partial<StockBottleRow> = {}): StockBottleRow {
  return { businessId: BUSINESS, venueId: VENUE, bottleId: id(500 + n), lotId: id(300 + lotN), locationId: id(400 + place),
    locationLabel: `Rack ${place}`, status, remainingMl, capacityMl: wine.volumeMl, identity: wine, ...overrides };
}

export function bottleRecord(overrides: Partial<BottleRecord> = {}): BottleRecord {
  return { businessId: BUSINESS, venueId: VENUE, bottleId: id(501), lotId: id(301), wineId: identity(1).wineId,
    status: "open", remainingMl: 450, capacityMl: 750, retired: false, place: { locationId: id(401), label: "Rack 1" },
    identity: identity(1), events: [], observedAt: OBSERVED, ...overrides };
}

export function receiptLine(receipt: number, wine: number, packageCount: number, receivedAt: string,
  overrides: Partial<ReceiptLineRow> = {}): ReceiptLineRow {
  const w = identity(wine);
  return { businessId: BUSINESS, venueId: VENUE, receiptId: id(600 + receipt), packageId: w.packageId, sourceRef: `INV-${receipt}`,
    receivedAt, correctsReceiptId: null, packageCount, volumeMl: w.volumeMl, producerName: w.producerName, wineName: w.wineName,
    vintageKind: w.vintageKind, vintageYear: w.vintageYear, reversed: false, reversedAt: null, correctionEventId: null, ...overrides };
}

/** The same line, reversed by ledger event `event` at `at`. */
export function reversed(line: ReceiptLineRow, event: number, at: string): ReceiptLineRow {
  return { ...line, reversed: true, reversedAt: at, correctionEventId: id(1200 + event) };
}

export function costRow(n: number, receipt: number, overrides: Partial<ReceiptCostRow> = {}): ReceiptCostRow {
  return { businessId: BUSINESS, venueId: VENUE, costId: id(700 + n), receiptId: id(600 + receipt), receiptLineId: null,
    component: "product", basis: "line_total", amountMinor: "12345", currency: "EUR", recordedAt: "2026-06-10T09:00:00.000Z", ...overrides };
}

export function catalogEntry(n: number, overrides: Partial<CatalogEntryRow> = {}): CatalogEntryRow {
  return { businessId: BUSINESS, venueId: VENUE, approvalId: id(800 + n), packageKind: "bottle", countryCode: "FR", ...identity(n), ...overrides };
}

export type FakeData = {
  stock?: Partial<StockSnapshot>;
  bottles?: BottleRecord[];
  receipts?: ReceiptLineRow[];
  costs?: ReceiptCostRow[];
  catalog?: CatalogEntryRow[];
  /** Receipt reads after the first, in order: lets a test change the records between reads. */
  laterReceipts?: ReceiptLineRow[][];
  fail?: boolean;
  /** What the unseen-bottle count answers: live tracked bottles at places the stock read cannot see (default 0). */
  unseenCount?: number | null;
  /** The caller's access ended while the tool was reading. */
  accessLost?: boolean;
};

/** In-memory ports that record every call. They do NOT filter by scope: the domain must. */
export function fakePorts(data: FakeData = {}) {
  const calls: { port: string; args: unknown[] }[] = [];
  const record = (port: string, ...args: unknown[]) => {
    calls.push({ port, args });
    if (data.fail) throw new Error("synthetic transport failure");
  };
  const ports: ToolPorts = {
    stock: {
      async readStock(scope) { record("stock", scope); return { lots: [], bottles: [], observedAt: OBSERVED, ...data.stock }; },
      async countUnseenBottles(scope, filter, seenLocationIds) {
        record("unseen", scope, filter, seenLocationIds);
        const { unseenCount } = data; // once: it may be a getter that answers differently each time
        return { count: unseenCount === undefined ? 0 : unseenCount };
      },
      async confirmAccess(scope) {
        record("access", scope);
        if (data.accessLost) throw new ToolRefusal("forbidden", "synthetic lost access");
      },
    },
    bottles: { async readBottle(scope, bottleId) {
      record("bottles", scope, bottleId);
      return data.bottles?.find((row) => row.bottleId === bottleId) ?? null;
    } },
    receiving: { async readReceiptLines(scope, bound) {
      const read = calls.filter((call) => call.port === "receiving").length;
      record("receiving", scope, bound);
      const rows = read === 0 ? data.receipts : data.laterReceipts?.[Math.min(read, data.laterReceipts.length) - 1] ?? data.receipts;
      return { rows: rows ?? [], observedAt: OBSERVED };
    } },
    costs: { async readCosts(scope, receiptIds, limit) {
      record("costs", scope, receiptIds, limit);
      // Like the adapter: ordered by receipt then cost, cut at `limit`. A receipt is read in full only when it
      // sorts before the first row left out; the rows of a receipt cut part-way still come back.
      const ids = [...new Set(receiptIds)];
      const rows = (data.costs ?? []).filter((row) => ids.includes(row.receiptId))
        .sort((a, b) => a.receiptId.localeCompare(b.receiptId) || a.costId.localeCompare(b.costId));
      const next = rows[limit];
      return { rows: rows.slice(0, limit), truncated: next !== undefined,
        completeReceiptIds: next === undefined ? ids : ids.filter((receiptId) => receiptId < next.receiptId) };
    } },
    catalog: { async readPackage(scope, packageId) {
      record("catalog", scope, packageId);
      return (data.catalog ?? []).filter((row) => row.packageId === packageId);
    },
    async readWine(scope, wineId, limit) {
      record("catalogWine", scope, wineId, limit);
      const rows = (data.catalog ?? []).filter((row) => row.wineId === wineId);
      return { rows: rows.slice(0, limit), truncated: rows.length > limit };
    },
    async listApproved(scope) { record("catalogList", scope); return [...(data.catalog ?? [])]; } },
    now: () => NOW,
  };
  return { ports, calls };
}

/** Asserts a value is plain JSON: it survives a JSON round trip unchanged and holds no undefined anywhere. */
export function isPlainJson(value: unknown, depth = 0): boolean {
  if (depth > 63) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => isPlainJson(item, depth + 1));
  if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return false;
  return Object.values(value).every((child) => child !== undefined && isPlainJson(child, depth + 1));
}
