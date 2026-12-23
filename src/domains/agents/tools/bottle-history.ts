import { z } from "zod";

import { scopeOf } from "./context";
import {
  isoTime, rowCap, STOCK_ADVISORY_NOTE, TOOL_CAPABILITIES, TOOL_EVIDENCE_CEILING, toolUuid, TRUNCATED_NOTE, type AgentTool, type EvidenceRef,
} from "./contract";
import { evidenceRef, wineLabel } from "./labels";
import { assertScoped, type BottleRecord, type ToolPorts } from "./ports";

const inputSchema = z.strictObject({ bottleId: toolUuid.describe("The tracked bottle to look up.") });
export type BottleHistoryInput = z.infer<typeof inputSchema>;

const ml = z.number().int().min(0);
const status = z.enum(["sealed", "open", "closed"]);
const eventSchema = z.strictObject({
  eventId: toolUuid,
  kind: z.enum(["open", "pour", "waste", "close", "undo", "count", "move", "write_off"]),
  occurredAt: isoTime,
  /** Signed change in ml: negative when wine left the bottle. */
  changeMl: z.number().int(),
  remainingMlAfter: ml,
  statusAfter: status,
  locationId: toolUuid,
  reversesEventId: toolUuid.nullable(),
});
const outputSchema = z.discriminatedUnion("found", [
  z.strictObject({ found: z.literal(false), bottleId: toolUuid }),
  z.strictObject({
    found: z.literal(true),
    asOf: isoTime,
    bottle: z.strictObject({
      bottleId: toolUuid,
      /** Always the bottle's wine, from its own record, even when its display name could not be read. */
      wineId: toolUuid,
      /** Null when the wine's name could not be read: the wine is known by wineId, never unknown. */
      wine: z.string().nullable(),
      status,
      remainingMl: ml,
      capacityMl: ml,
      retired: z.boolean(),
      place: z.string().nullable(),
      locationId: toolUuid.nullable(),
      /** Present only for a bottle that is not retired but whose place could not be read: its place is unknown, not empty. */
      placeUnavailable: z.literal(true).optional(),
    }),
    /** The latest events, oldest first. */
    events: z.array(eventSchema),
    /** Present only when every event is shown. Reversed events are not counted; a write-off counts as waste. */
    totals: z.strictObject({ events: ml, pouredMl: ml, wastedMl: ml }).optional(),
  }),
]);
export type BottleHistoryOutput = z.infer<typeof outputSchema>;

export function bottleEvidence(record: BottleRecord): EvidenceRef {
  const wine = record.identity ? wineLabel(record.identity) : "Wine name unavailable";
  return evidenceRef("bottle", record.bottleId,
    `${record.status}, ${record.remainingMl} of ${record.capacityMl} ml · ${wine}${record.place ? ` · ${record.place.label}` : ""}`,
    record.observedAt);
}

function totals(record: BottleRecord) {
  const reversed = new Set(record.events.flatMap((event) => event.reversesEventId ? [event.reversesEventId] : []));
  let pouredMl = 0, wastedMl = 0;
  for (const event of record.events) {
    if (reversed.has(event.eventId)) continue;
    const out = Math.max(0, event.beforeMl - event.afterMl);
    if (event.kind === "pour") pouredMl += out;
    if (event.kind === "waste" || event.kind === "write_off") wastedMl += out;
  }
  return { events: record.events.length, pouredMl, wastedMl };
}

export function bottleHistoryTool(ports: ToolPorts): AgentTool<BottleHistoryInput, BottleHistoryOutput> {
  return {
    name: "bottle_history",
    description: "Where one tracked bottle is, how much is left, and what happened to it (opened, poured, wasted, "
      + "moved, counted, written off, closed), from the bottle's own ledger events at this venue. placeUnavailable means the "
      + "bottle's place could not be read: never name a place for it. A null wine means its name could not be read: "
      + "the wine is still the one named by wineId. " + STOCK_ADVISORY_NOTE + " " + TRUNCATED_NOTE,
    inputSchema,
    outputSchema,
    requires: [TOOL_CAPABILITIES.viewCatalog],
    effect: "read",
    async run(context, input) {
      const scope = scopeOf(context);
      const record = await ports.bottles.readBottle(scope, input.bottleId.toLowerCase());
      if (record === null) return { data: { found: false, bottleId: input.bottleId }, evidence: [], truncated: false, read: "empty" };
      assertScoped(scope, [record]);
      // One evidence ref is the bottle itself; the events share what is left.
      const cap = Math.min(rowCap(context), TOOL_EVIDENCE_CEILING - 1);
      const shown = record.events.slice(-cap);
      const truncated = shown.length < record.events.length;
      const wine = record.identity ? wineLabel(record.identity) : null;
      // Most relevant first: the bottle as it is now, then its events newest first.
      const evidence: EvidenceRef[] = [bottleEvidence(record), ...[...shown].reverse().map((event) => evidenceRef("bottle_event",
        event.eventId, `${event.kind}: ${event.beforeMl} → ${event.afterMl} ml${wine ? ` · ${wine}` : ""}`, event.occurredAt))];
      return {
        data: {
          found: true,
          asOf: record.observedAt,
          bottle: { bottleId: record.bottleId, wineId: record.wineId, wine, status: record.status, remainingMl: record.remainingMl,
            capacityMl: record.capacityMl, retired: record.retired, place: record.place?.label ?? null,
            locationId: record.place?.locationId ?? null,
            ...(record.placeUnavailable && !record.retired && record.place === null ? { placeUnavailable: true as const } : {}) },
          events: shown.map((event) => ({ eventId: event.eventId, kind: event.kind, occurredAt: event.occurredAt,
            changeMl: event.afterMl - event.beforeMl, remainingMlAfter: event.afterMl, statusAfter: event.statusAfter,
            locationId: event.locationId, reversesEventId: event.reversesEventId })),
          ...(truncated ? {} : { totals: totals(record) }),
        },
        evidence,
        truncated,
        read: "rows",
      };
    },
  };
}
