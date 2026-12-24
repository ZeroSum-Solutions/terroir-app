import { z } from "zod";

import { scopeOf } from "./context";
import {
  isoTime, TOOL_CAPABILITIES, TOOL_EVIDENCE_CEILING, toolUuid, ToolRefusal, TRUNCATED_NOTE, type AgentTool, type EvidenceRef,
} from "./contract";
import { evidenceRef } from "./labels";
import { assertScoped, type PlaceRow, type ToolPorts } from "./ports";
import { STOCK_COVERAGE_SCOPE, summarizeStock } from "./stock-on-hand";

/** At most this many places are cited, so stock keeps room under the evidence ceiling. */
const PLACE_BUDGET = 100;

const inputSchema = z.strictObject({});
export type VenueOverviewInput = z.infer<typeof inputSchema>;

const count = z.number().int().min(0);
const incomplete = z.strictObject({ complete: z.literal(false), reason: z.string() });
const roomSchema = z.strictObject({
  placeId: toolUuid, name: z.string(), activeBins: count, evidenceIds: z.array(z.string()).min(1),
});
const placesSchema = z.union([
  z.strictObject({
    complete: z.literal(true), activeRooms: count, activeBins: count, rooms: z.array(roomSchema),
    evidenceIds: z.array(z.string()).min(1),
  }),
  incomplete,
]);
const stockSchema = z.union([
  z.strictObject({
    complete: z.literal(true), coverageScope: z.literal(STOCK_COVERAGE_SCOPE),
    sealedPackages: count, openBottles: count, openRemainingMl: count, wines: count, evidenceIds: z.array(z.string()).min(1),
  }),
  incomplete,
]);
const outputSchema = z.strictObject({ asOf: isoTime, places: placesSchema, stock: stockSchema });
export type VenueOverviewOutput = z.infer<typeof outputSchema>;

function placeRef(row: PlaceRow, asOf: string): EvidenceRef {
  return evidenceRef("place", row.placeId, `active ${row.kind} · ${row.name}`, asOf);
}

const refId = (ref: EvidenceRef) => `${ref.kind}:${ref.id}`;

export function venueOverviewTool(ports: ToolPorts): AgentTool<VenueOverviewInput, VenueOverviewOutput> {
  return {
    name: "venue_overview",
    description: "The shape of this venue in one read: how many rooms and bins are set up and active, the rooms by name "
      + "with their active bins, and the stock at active places in total (sealed packages, open bottles, wines). "
      + "A place that has been switched off is not shown and its stock is not in the totals. A section marked "
      + "complete false was too large to total from here: say so and use stock_on_hand or ask for the Places screen. "
      + "Stock figures cover active places only and are advisory, as of the time given. " + TRUNCATED_NOTE,
    inputSchema,
    outputSchema,
    requires: [TOOL_CAPABILITIES.viewCatalog],
    effect: "read",
    async run(context) {
      if (!ports.places) throw new ToolRefusal("unavailable", "Places cannot be read here.");
      const scope = scopeOf(context);
      const [placeRead, snapshot] = await Promise.all([ports.places.readPlaces(scope), ports.stock.readStock(scope)]);
      assertScoped(scope, [...placeRead.rows, ...snapshot.lots, ...snapshot.bottles]);

      const evidence: EvidenceRef[] = [];
      let truncated = false;
      let places: z.infer<typeof placesSchema>;
      // The database hides switched-off places from a person; one that arrives anyway is left out, never counted.
      const rows = placeRead.rows.filter((row) => row.active);
      if (rows.length > PLACE_BUDGET) {
        truncated = true;
        places = { complete: false, reason: "This venue has more places than one answer can cite." };
      } else {
        const rooms = rows.filter((row) => row.kind === "room").sort((a, b) => a.name.localeCompare(b.name) || a.placeId.localeCompare(b.placeId));
        const refs = rows.map((row) => placeRef(row, placeRead.observedAt));
        const refOf = new Map(rows.map((row, i) => [row.placeId, refs[i]]));
        // A bin counts under the room it sits in, through its parent link: never by name.
        const binsIn = (roomId: string) => rows.filter((row) => row.kind === "bin" && row.parentId === roomId).length;
        const setUp = rows.length === 0
          ? [evidenceRef("places_read", `${scope.venueId}:places`, "No places recorded", placeRead.observedAt)] : refs;
        evidence.push(...setUp);
        places = {
          complete: true,
          activeRooms: rooms.length,
          activeBins: rows.filter((row) => row.kind === "bin").length,
          rooms: rooms.map((room) => ({ placeId: room.placeId, name: room.name, activeBins: binsIn(room.placeId),
            evidenceIds: [refId(refOf.get(room.placeId) as EvidenceRef)] })),
          evidenceIds: setUp.map(refId),
        };
      }

      const summary = summarizeStock(snapshot, {}, TOOL_EVIDENCE_CEILING, TOOL_EVIDENCE_CEILING - evidence.length);
      let stock: z.infer<typeof stockSchema>;
      if (summary.truncated) {
        truncated = true;
        stock = { complete: false, reason: "More stock records exist than one answer can cite." };
      } else {
        const refs = summary.groups.length === 0
          ? [evidenceRef("stock_read", `${scope.venueId}:stock`, "No stock at active places", snapshot.observedAt)] : summary.evidence;
        evidence.push(...refs);
        const totals = summary.totals ?? { sealedPackages: 0, openBottles: 0, openRemainingMl: 0 };
        stock = {
          complete: true, coverageScope: STOCK_COVERAGE_SCOPE, sealedPackages: totals.sealedPackages, openBottles: totals.openBottles,
          openRemainingMl: totals.openRemainingMl, wines: new Set(summary.identities.map((identity) => identity.wineId)).size,
          evidenceIds: refs.map(refId),
        };
      }
      const empty = places.complete && places.rooms.length === 0 && stock.complete && stock.sealedPackages === 0 && stock.openBottles === 0;
      // Evidence is never empty: both sections cite a record or the fact that none exist; a cut section has no figure.
      if (evidence.length === 0) evidence.push(evidenceRef("venue_read", `${scope.venueId}:overview`, "Venue overview read", snapshot.observedAt));
      return { data: { asOf: snapshot.observedAt, places, stock }, evidence, truncated, read: empty ? "empty" : "rows" };
    },
  };
}
