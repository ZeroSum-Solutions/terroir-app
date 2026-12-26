import type {
  BottleOpeningPort, LossesReadPort, LossKind, PlacesReadPort, VenueSettingsReadPort,
} from "@/domains/agents/tools";
import { readPilotLosses } from "@/adapters/pilot/losses-read";
import { readBottleOpenings } from "@/adapters/pilot/open-bottle-age";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { readVenuePlaces } from "@/adapters/pilot/venue-places";
import { readVenueSettings } from "@/adapters/pilot/venue-settings/venue-settings";
import { custodyScope, wineIdentity } from "./stock-ports";

/**
 * Ports for losses, opening times and places, over the caller's OWN client and the readers the screens use. The
 * database checks access in each, and the domain checks scope again on every row.
 */

export function createLossesReadPort(client: ReceivingDb, now: () => Date): LossesReadPort {
  return {
    async readLosses(scope, range) {
      const losses = await readPilotLosses(client, scope.actorUserId, custodyScope(scope), range);
      return {
        businessId: losses.scope.tenantId, venueId: losses.scope.venueId, from: losses.from, to: losses.to,
        entryCount: losses.entryCount, truncated: losses.truncated, observedAt: now().toISOString(),
        totals: losses.totals.map((row) => ({ kind: row.kind as LossKind, reason: row.reason, entries: row.entries,
          wholeBottles: row.wholeBottles, volumeMl: row.amountMl })),
        entries: losses.entries.map((entry) => ({
          businessId: losses.scope.tenantId, venueId: losses.scope.venueId, eventId: entry.eventId, bottleId: entry.bottleId,
          kind: entry.kind as LossKind, reason: entry.reason, note: entry.note, occurredAt: entry.occurredAt,
          volumeMl: entry.amountMl, wholeBottle: entry.wholeBottle, identity: wineIdentity(entry.identity),
        })),
      };
    },
  };
}

export function createBottleOpeningPort(client: ReceivingDb, now: () => Date): BottleOpeningPort {
  return {
    async readOpenings(scope, bottleIds) {
      const rows = await readBottleOpenings(client, custodyScope(scope), bottleIds);
      return {
        rows: rows.map((row) => ({ businessId: scope.businessId, venueId: scope.venueId, bottleId: row.bottleId, openedAt: row.openedAt })),
        observedAt: now().toISOString(),
      };
    },
  };
}

export function createPlacesReadPort(client: ReceivingDb, now: () => Date): PlacesReadPort {
  return {
    async readPlaces(scope) {
      const workspace = await readVenuePlaces(client, scope.actorUserId, custodyScope(scope));
      return {
        rows: workspace.places.map((place) => ({ businessId: workspace.scope.tenantId, venueId: workspace.scope.venueId,
          placeId: place.placeId, parentId: place.parentId, kind: place.kind, name: place.name, active: place.active })),
        observedAt: now().toISOString(), permissions: workspace.permissions,
      };
    },
  };
}

/** Drops the currency and the recorded currencies from the screen's read: they are money-shaped and the tool never returns them. */
export function createVenueSettingsReadPort(client: ReceivingDb, now: () => Date): VenueSettingsReadPort {
  return {
    async readSettings(scope) {
      const settings = await readVenueSettings(client, { businessId: scope.businessId, venueId: scope.venueId });
      return {
        row: { businessId: settings.businessId, venueId: settings.venueId, settingsVersion: settings.settingsVersion, timeZone: settings.timeZone,
          dayStartHour: settings.dayStartHour, updatedAt: settings.updatedAt, canEdit: settings.canEdit },
        observedAt: now().toISOString(),
      };
    },
  };
}
