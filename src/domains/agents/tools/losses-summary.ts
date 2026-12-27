import { z } from "zod";

import { scopeOf } from "./context";
import {
  isoTime, rowCap, TOOL_CAPABILITIES, TOOL_EVIDENCE_CEILING, toolUuid, ToolRefusal, TRUNCATED_NOTE, type AgentTool, type EvidenceRef,
} from "./contract";
import { evidenceRef, utcDate, wineLabel } from "./labels";
import { assertScoped, type LossEntryRow, type LossTotalRow, type ToolPorts } from "./ports";

const DEFAULT_DAYS = 30;
const MAX_DAYS = 365;

const inputSchema = z.strictObject({
  days: z.number().int().min(1).max(MAX_DAYS).optional().describe(`How many days back to look. Default ${DEFAULT_DAYS}.`),
});
export type LossesSummaryInput = z.infer<typeof inputSchema>;

const count = z.number().int().min(0);
const kind = z.enum(["write_off", "waste", "comp"]);
/*
 * No field here is named like money (cost, price, amount, currency): a loss is a quantity of wine, never a value, so
 * the answer is the same for a person without cost rights. Quantities are `volumeMl`.
 */
const totalSchema = z.strictObject({
  kind, reason: z.string().nullable(), entries: count, wholeBottles: count, volumeMl: count, evidenceIds: z.array(z.string()).min(1),
});
const entrySchema = z.strictObject({
  eventId: toolUuid, bottleId: toolUuid, kind, reason: z.string().nullable(), wine: z.string(), occurredAt: isoTime,
  volumeMl: count, wholeBottle: z.boolean(),
  /** A person typed a note with this loss. The note itself never leaves the port: it can name anyone or anything. */
  hasNote: z.literal(true).optional(),
  evidenceIds: z.array(z.string()).min(1),
});
const outputSchema = z.strictObject({
  asOf: isoTime, from: isoTime, to: isoTime,
  /** Every entry of the period, shown or not. */
  entryCount: count,
  /** The database's totals over the whole period, by kind and reason. */
  totals: z.array(totalSchema),
  /** The latest entries, newest first. Fewer than `entryCount` when truncated. */
  entries: z.array(entrySchema),
});
export type LossesSummaryOutput = z.infer<typeof outputSchema>;

const KIND_WORDS: Record<LossTotalRow["kind"], string> = { write_off: "written off", waste: "wasted", comp: "given away" };

function totalRef(venueId: string, from: string, row: LossTotalRow, asOf: string): EvidenceRef {
  return evidenceRef("loss_total", `${venueId}:${row.kind}:${row.reason ?? "none"}:${from}`,
    `${row.entries} ${KIND_WORDS[row.kind]}${row.reason ? ` (${row.reason})` : ""} in the period`, asOf);
}

function entryRef(row: LossEntryRow): EvidenceRef {
  return evidenceRef("loss_event", row.eventId, `${KIND_WORDS[row.kind]}, ${row.volumeMl} ml · ${wineLabel(row.identity)}`, row.occurredAt);
}

/** The part of a second that Date.parse drops, so two entries in the same millisecond keep the database's order. */
const microseconds = (time: string) => Number((/\.(\d+)/.exec(time)?.[1] ?? "").padEnd(6, "0").slice(0, 6));

export function lossesSummaryTool(ports: ToolPorts): AgentTool<LossesSummaryInput, LossesSummaryOutput> {
  return {
    name: "losses_summary",
    description: "What this venue lost or gave away over a rolling period of days counted back from now in UTC (not the Losses screen's local calendar days), as the Losses screen lists it: write-offs, waste from "
      + "open bottles and comps, with the database's totals by kind and reason and the latest entries, newest first. "
      + "Quantities are millilitres; no money is ever returned. hasNote means a person typed a note with "
      + "that loss: it isn't given here, so say it is on the Losses screen and never guess what it says. A loss is a recorded event, never an accusation. "
      + "An empty period means nothing was recorded, not that nothing was lost. " + TRUNCATED_NOTE,
    inputSchema,
    outputSchema,
    requires: [TOOL_CAPABILITIES.viewCatalog],
    effect: "read",
    async run(context, input) {
      if (!ports.losses) throw new ToolRefusal("unavailable", "Losses cannot be read here.");
      const scope = scopeOf(context);
      const now = ports.now();
      const to = now.toISOString();
      const from = new Date(now.getTime() - (input.days ?? DEFAULT_DAYS) * 86_400_000).toISOString();
      const snapshot = await ports.losses.readLosses(scope, { from, to, limit: rowCap(context) });
      assertScoped(scope, [snapshot, ...snapshot.entries]);

      const totalRefs = snapshot.totals.map((row) => totalRef(scope.venueId, snapshot.from, row, snapshot.observedAt));
      const periodRef = evidenceRef("losses_read", `${scope.venueId}:${snapshot.from}:${snapshot.to}`,
        `Losses recorded from ${utcDate(snapshot.from)} to ${utcDate(snapshot.to)}`, snapshot.observedAt);
      const room = Math.max(0, Math.min(rowCap(context), TOOL_EVIDENCE_CEILING - totalRefs.length - 1));
      const newest = [...snapshot.entries].sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt) || microseconds(b.occurredAt) - microseconds(a.occurredAt) || b.eventId.localeCompare(a.eventId));
      const shown = newest.slice(0, room);

      const entries = shown.map((row) => {
        const ref = entryRef(row);
        return { eventId: row.eventId, bottleId: row.bottleId, kind: row.kind, reason: row.reason, wine: wineLabel(row.identity),
          occurredAt: row.occurredAt, volumeMl: row.volumeMl, wholeBottle: row.wholeBottle, ...(row.note?.trim() ? { hasNote: true as const } : {}),
          evidenceIds: [`${ref.kind}:${ref.id}`] };
      });
      const totals = snapshot.totals.map((row, i) => ({ ...row, evidenceIds: [`${totalRefs[i].kind}:${totalRefs[i].id}`] }));
      return {
        data: { asOf: snapshot.observedAt, from: snapshot.from, to: snapshot.to, entryCount: snapshot.entryCount, totals, entries },
        evidence: [periodRef, ...totalRefs, ...shown.map(entryRef)],
        truncated: snapshot.truncated || shown.length < snapshot.entryCount,
        read: snapshot.entryCount === 0 ? "empty" : "rows",
      };
    },
  };
}
