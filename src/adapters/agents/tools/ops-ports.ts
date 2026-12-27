import {
  ToolRefusal, type BottleOpeningPort, type LossesReadPort, type LossKind, type PlacesReadPort, type ToolScope, type VenueSettingsReadPort,
} from "@/domains/agents/tools";
import { LossesReadError, readPilotLosses } from "@/adapters/pilot/losses-read";
import { OpenBottleAgeError, readBottleOpenings } from "@/adapters/pilot/open-bottle-age";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { readVenuePlaces } from "@/adapters/pilot/venue-places";
import { readVenueSettings, VenueSettingsRefusal } from "@/adapters/pilot/venue-settings/venue-settings";
import { readStockAccess } from "@/adapters/pilot/wine-advice-stock";
import { DiscoverAccessError } from "@/domains/pilot/advice/limits";
import { custodyScope, wineIdentity } from "./stock-ports";

/**
 * Ports for losses, opening times and places, over the caller's OWN client and the readers the screens use. The
 * database checks access in each, and the domain checks scope again on every row. A reader's own "no" is a refusal here: anything else it throws is a failed read.
 */
function refusalOf(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const denied = (error instanceof LossesReadError && error.code === "LOSSES_DENIED") || error.message === "venue_places_denied"
    || (error instanceof VenueSettingsRefusal && error.code === "VENUE_SETTINGS_DENIED") || error instanceof DiscoverAccessError;
  if (denied) return new ToolRefusal("forbidden", "Access to this venue's records has ended.");
  if (error instanceof OpenBottleAgeError && error.message === "open_age_scope_mismatch") {
    return new ToolRefusal("scope_mismatch", "A record from another venue was returned and refused.");
  }
  return error;
}

async function orRefusal<T>(read: Promise<T>): Promise<T> {
  try { return await read; } catch (error) { throw refusalOf(error); }
}

const accessScope = (scope: ToolScope) => ({ actorUserId: scope.actorUserId, actorId: scope.actorId, tenantId: scope.businessId, venueId: scope.venueId });

export function createLossesReadPort(client: ReceivingDb, now: () => Date): LossesReadPort {
  return {
    async readLosses(scope, range) {
      const losses = await orRefusal(readPilotLosses(client, scope.actorUserId, custodyScope(scope), range));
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
      const rows = await orRefusal(readBottleOpenings(client, custodyScope(scope), bottleIds));
      // Row security turns lost access into no rows, which would read as "no opening on record". Ask again, after the read.
      await orRefusal(readStockAccess(client, accessScope(scope)));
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
      const workspace = await orRefusal(readVenuePlaces(client, scope.actorUserId, custodyScope(scope)));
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
      const settings = await orRefusal(readVenueSettings(client, { businessId: scope.businessId, venueId: scope.venueId }));
      return {
        row: { businessId: settings.businessId, venueId: settings.venueId, settingsVersion: settings.settingsVersion, timeZone: settings.timeZone,
          dayStartHour: settings.dayStartHour, updatedAt: settings.updatedAt, canEdit: settings.canEdit },
        observedAt: now().toISOString(),
      };
    },
  };
}
