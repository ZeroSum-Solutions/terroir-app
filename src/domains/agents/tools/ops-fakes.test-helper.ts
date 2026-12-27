import { BUSINESS, fakePorts, id, identity, NOW, OBSERVED, VENUE, type FakeData } from "./fixtures.test-helper";
import type { LossEntryRow, LossesSnapshot, PlaceRow, ToolPorts, BottleOpeningRow, VenueSettingsRow } from "./ports";

export function lossEntry(n: number, overrides: Partial<LossEntryRow> = {}): LossEntryRow {
  return { businessId: BUSINESS, venueId: VENUE, eventId: id(1300 + n), bottleId: id(500 + n), kind: "write_off", reason: "broken",
    note: null, occurredAt: `2026-06-${String(10 + n).padStart(2, "0")}T10:00:00.000Z`, volumeMl: 750, wholeBottle: true,
    identity: identity(1), ...overrides };
}

export function placeRow(n: number, kind: PlaceRow["kind"], name: string, overrides: Partial<PlaceRow> = {}): PlaceRow {
  return { businessId: BUSINESS, venueId: VENUE, placeId: id(400 + n), parentId: null, kind, name, active: true, ...overrides };
}

export type OpsData = FakeData & {
  losses?: Partial<LossesSnapshot>;
  openings?: BottleOpeningRow[];
  /** The opening rows exactly as given: none filled in, none left out. */
  openingRows?: BottleOpeningRow[];
  places?: PlaceRow[];
  permissions?: { managePlaces: boolean; placeSealed: boolean };
  settings?: Partial<VenueSettingsRow>;
  failOps?: boolean;
};

/** The base fakes plus the three ports the ops tools read, recording their calls. */
export function opsPorts(data: OpsData = {}) {
  const base = fakePorts(data);
  const ops: { port: string; args: unknown[] }[] = [];
  const record = (port: string, ...args: unknown[]) => {
    ops.push({ port, args });
    if (data.failOps) throw new Error("synthetic transport failure");
  };
  const ports: ToolPorts = {
    ...base.ports,
    losses: { async readLosses(scope, range) {
      record("losses", scope, range);
      const entries = data.losses?.entries ?? [];
      return { businessId: BUSINESS, venueId: VENUE, from: range.from, to: range.to, entryCount: entries.length, totals: [],
        entries, truncated: false, observedAt: OBSERVED, ...data.losses };
    } },
    openings: { async readOpenings(scope, bottleIds) {
      record("openings", scope, bottleIds);
      return { rows: data.openingRows ?? bottleIds.map((bottleId) => data.openings?.find((row) => row.bottleId === bottleId)
        ?? { businessId: BUSINESS, venueId: VENUE, bottleId, openedAt: null }), observedAt: OBSERVED };
    } },
    places: { async readPlaces(scope) { record("places", scope); return { rows: data.places ?? [], observedAt: OBSERVED, ...(data.permissions ? { permissions: data.permissions } : {}) }; } },
    settings: { async readSettings(scope) {
      record("settings", scope);
      return { row: { businessId: BUSINESS, venueId: VENUE, settingsVersion: 3, timeZone: "Europe/Paris", dayStartHour: 4, updatedAt: "2026-06-01T08:00:00.000Z", canEdit: false, ...data.settings }, observedAt: OBSERVED };
    } },
  };
  return { ports, ops, calls: base.calls, now: NOW };
}
