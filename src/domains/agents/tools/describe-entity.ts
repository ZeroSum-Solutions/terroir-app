import { z } from "zod";

import { ENTITY_KINDS, scopeOf, UUID_PATTERN, type EntityKind, type ToolContext } from "./context";
import { rowCap, TOOL_CAPABILITIES, type AgentTool, type EvidenceRef, type ToolResult } from "./contract";
import { bottleEvidence } from "./bottle-history";
import { wineLabel } from "./labels";
import { assertScoped, type ToolPorts } from "./ports";
import { summarizeStock } from "./stock-on-hand";

const inputSchema = z.strictObject({});
export type DescribeEntityInput = z.infer<typeof inputSchema>;

const factSchema = z.strictObject({ label: z.string(), value: z.union([z.string(), z.number()]) });
const outputSchema = z.discriminatedUnion("described", [
  z.strictObject({
    described: z.literal(false),
    reason: z.enum(["no_entity", "not_found", "unsupported_kind"]),
    kind: z.enum(ENTITY_KINDS).optional(),
  }),
  z.strictObject({
    described: z.literal(true),
    kind: z.enum(ENTITY_KINDS),
    id: z.string(),
    title: z.string(),
    facts: z.array(factSchema).max(20),
  }),
]);
export type DescribeEntityOutput = z.infer<typeof outputSchema>;
type Result = ToolResult<DescribeEntityOutput>;

const missing = (kind: EntityKind, reason: "not_found" | "unsupported_kind" = "not_found"): Result =>
  ({ data: { described: false, reason, kind }, evidence: [], truncated: false });

async function describeBottle(ports: ToolPorts, context: ToolContext, id: string): Promise<Result> {
  const scope = scopeOf(context);
  const record = await ports.bottles.readBottle(scope, id);
  if (record === null) return missing("bottle");
  assertScoped(scope, [record]);
  return { data: { described: true, kind: "bottle", id: record.bottleId,
    title: record.identity ? wineLabel(record.identity) : "Tracked bottle, wine unknown",
    facts: [
      { label: "status", value: record.retired ? `${record.status}, retired` : record.status },
      { label: "remaining ml", value: record.remainingMl },
      { label: "capacity ml", value: record.capacityMl },
      { label: "place", value: record.place?.label ?? "no current place" },
    ] }, evidence: [bottleEvidence(record)], truncated: false };
}

async function describePackage(ports: ToolPorts, context: ToolContext, id: string): Promise<Result> {
  const scope = scopeOf(context);
  const entries = await ports.catalog.readPackage(scope, id);
  assertScoped(scope, entries);
  const entry = entries.find((row) => row.packageId === id);
  if (!entry) return missing("package");
  const asOf = ports.now().toISOString();
  const evidence: EvidenceRef[] = [{ kind: "catalog_approval", id: entry.approvalId, label: `approved · ${wineLabel(entry)}`, asOf }];
  return { data: { described: true, kind: "package", id, title: wineLabel(entry), facts: [
    { label: "package kind", value: entry.packageKind },
    { label: "volume ml", value: entry.volumeMl },
    { label: "country", value: entry.countryCode ?? "unknown" },
    { label: "approved at this venue", value: "yes" },
  ] }, evidence, truncated: false };
}

async function describeWine(ports: ToolPorts, context: ToolContext, id: string): Promise<Result> {
  const scope = scopeOf(context);
  const snapshot = await ports.stock.readStock(scope);
  assertScoped(scope, [...snapshot.lots, ...snapshot.bottles]);
  const summary = summarizeStock(snapshot, { wineId: id }, rowCap(context));
  const first = summary.groups[0];
  if (!first) return missing("wine");
  const title = `${first.wine.split(" · ").slice(0, -1).join(" · ")}`;
  const facts = summary.totals ? [
    { label: "sealed packages on hand", value: summary.totals.sealedPackages },
    { label: "open bottles", value: summary.totals.openBottles },
    { label: "places", value: summary.totals.groups },
  ] : [{ label: "on hand", value: "too many places to total here; use stock_on_hand" }];
  return { data: { described: true, kind: "wine", id, title, facts }, evidence: summary.evidence, truncated: summary.truncated };
}

async function describeDelivery(ports: ToolPorts, context: ToolContext, id: string): Promise<Result> {
  const scope = scopeOf(context);
  const { rows } = await ports.receiving.readReceiptLines(scope);
  assertScoped(scope, rows);
  const lines = rows.filter((row) => row.receiptId === id)
    .sort((a, b) => wineLabel(a).localeCompare(wineLabel(b)) || a.packageId.localeCompare(b.packageId));
  const head = lines[0];
  if (!head) return missing("delivery");
  const shown = lines.slice(0, rowCap(context));
  const truncated = shown.length < lines.length;
  const evidence: EvidenceRef[] = shown.map((row) => ({ kind: "receipt_line", id: `${row.receiptId}:${row.packageId}`,
    label: `${row.packageCount} received · ${wineLabel(row)}${row.reversed ? " · reversed" : ""}`, asOf: row.receivedAt }));
  const facts = [
    { label: "received at", value: head.receivedAt },
    { label: "reversed", value: head.reversed ? "yes" : "no" },
    ...(truncated ? [] : [
      { label: "wines", value: lines.length },
      { label: "packages received", value: lines.reduce((sum, row) => sum + row.packageCount, 0) },
    ]),
  ];
  return { data: { described: true, kind: "delivery", id, title: `Receipt ${head.sourceRef}`, facts }, evidence, truncated };
}

export function describeEntityTool(ports: ToolPorts): AgentTool<DescribeEntityInput, DescribeEntityOutput> {
  return {
    name: "screen_describe_entity",
    description: "Describes the bottle, wine, package or delivery open on the user's screen, from this venue's records. "
      + "Takes no input: the entity comes from the screen, never from the conversation.",
    inputSchema,
    outputSchema,
    requires: [TOOL_CAPABILITIES.catalog],
    effect: "read",
    async run(context) {
      const entity = context.screen.entity;
      if (!entity) return { data: { described: false, reason: "no_entity" }, evidence: [], truncated: false };
      // Screen state comes from the client: an id that is not a record id resolves to nothing, without a read.
      if (!UUID_PATTERN.test(entity.id)) return missing(entity.kind);
      const id = entity.id.toLowerCase();
      switch (entity.kind) {
        case "bottle": return describeBottle(ports, context, id);
        case "package": return describePackage(ports, context, id);
        case "wine": return describeWine(ports, context, id);
        case "delivery": return describeDelivery(ports, context, id);
        case "count": return missing("count", "unsupported_kind");
      }
    },
  };
}
