import { z } from "zod";

import { ENTITY_KINDS, scopeOf, UUID_PATTERN, type EntityKind, type ToolContext } from "./context";
import {
  rowCap, STOCK_ADVISORY_NOTE, TOOL_CAPABILITIES, TOOL_EVIDENCE_CEILING, TRUNCATED_NOTE, type AgentTool, type EvidenceRef, type ToolResult,
} from "./contract";
import { bottleEvidence } from "./bottle-history";
import { evidenceRef, receiptName, wineLabel, wineTitle } from "./labels";
import { assertScoped, type ToolPorts } from "./ports";
import { readReceiptsConsistently } from "./receipt-read";
import { lineEvidence, reversalEvidence } from "./receiving-recent";
import { ACTIVE_PLACES_NOTE, STOCK_COVERAGE_SCOPE, summarizeStock, unseenBottlePossible } from "./stock-on-hand";

/** Rows and refs one description may use. */
const budgetOf = (context: ToolContext) => Math.min(rowCap(context), TOOL_EVIDENCE_CEILING);

const inputSchema = z.strictObject({});
export type DescribeEntityInput = z.infer<typeof inputSchema>;

const factSchema = z.strictObject({ label: z.string(), value: z.union([z.string(), z.number()]) });
const describedHead = { described: z.literal(true), id: z.string(), title: z.string(), facts: z.array(factSchema).max(20) };
const outputSchema = z.union([
  z.strictObject({
    described: z.literal(false),
    reason: z.enum(["no_entity", "not_found", "unsupported_kind"]),
    kind: z.enum(ENTITY_KINDS).optional(),
  }),
  // A wine or package description speaks about stock, and the stock reader sees active places only.
  z.strictObject({ ...describedHead, kind: z.enum(["wine", "package"]), coverageScope: z.literal(STOCK_COVERAGE_SCOPE),
    /** Present only when a live tracked bottle of this wine sits at a place the stock read did not see. */
    uncountedBottlesPossible: z.literal(true).optional() }),
  z.strictObject({ ...describedHead, kind: z.enum(["bottle", "delivery"]) }),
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
    // History can carry the wine id without a display identity: keep the id, never call the wine unknown.
    title: record.identity ? wineLabel(record.identity) : "Tracked bottle · Wine name unavailable",
    facts: [
      ...(record.identity ? [] : [{ label: "wine id", value: record.wineId }]),
      { label: "status", value: record.retired ? `${record.status}, retired` : record.status },
      { label: "remaining ml", value: record.remainingMl },
      { label: "capacity ml", value: record.capacityMl },
      { label: "place", value: record.place?.label ?? (record.retired ? "none, retired" : "unavailable") },
    ] }, evidence: [bottleEvidence(record)], truncated: false };
}

async function describePackage(ports: ToolPorts, context: ToolContext, id: string): Promise<Result> {
  const scope = scopeOf(context);
  const entries = await ports.catalog.readPackage(scope, id);
  assertScoped(scope, entries);
  const entry = entries.find((row) => row.packageId === id);
  if (!entry) return missing("package");
  const asOf = ports.now().toISOString();
  const evidence: EvidenceRef[] = [evidenceRef("catalog_approval", entry.approvalId, `approved · ${wineLabel(entry)}`, asOf)];
  return { data: { described: true, kind: "package", id, title: wineLabel(entry), coverageScope: STOCK_COVERAGE_SCOPE, facts: [
    { label: "package kind", value: entry.packageKind },
    { label: "volume ml", value: entry.volumeMl },
    { label: "country", value: entry.countryCode ?? "unknown" },
    { label: "approved at this venue", value: "yes" },
  ] }, evidence, truncated: false };
}

/**
 * A wine approved at this venue with nothing on hand: the screen can show it,
 * so it is described from its approvals (one bounded read) and the empty stock
 * read. A wine with neither stays not found.
 */
/**
 * Said as a fact too, so a reader of the facts alone never takes the figures as
 * the whole venue. "May be": one flag covers a bottle found and a check skipped.
 */
const UNSEEN_FACT = { label: "uncounted bottles", value: "a tracked bottle of this wine may be at a place this read cannot see" };
const unseenParts = (unseen: boolean) => unseen ? { uncountedBottlesPossible: true as const } : {};

async function describeApprovedWine(ports: ToolPorts, context: ToolContext, id: string, stockAsOf: string,
  unseen: boolean): Promise<Result> {
  const scope = scopeOf(context);
  // One ref is the empty stock read; at least one approval is always read, so a small budget still finds the wine.
  const { rows, truncated } = await ports.catalog.readWine(scope, id, Math.max(1, budgetOf(context) - 1));
  assertScoped(scope, rows);
  const approvals = rows.filter((row) => row.wineId === id);
  // An approval left out of a cut read, or a bottle at an unseen place, could be another vintage: then none is named.
  const title = wineTitle(approvals, !truncated && !unseen);
  // A tracked bottle of this wine may be at a place the stock read cannot see: then the wine is not called "not found".
  if (title === null && unseen) {
    return { data: { described: true, kind: "wine", id, title: "Wine name unavailable", coverageScope: STOCK_COVERAGE_SCOPE,
      uncountedBottlesPossible: true, facts: [{ label: "on hand at active places", value: "none" }, UNSEEN_FACT] },
    evidence: [evidenceRef("stock_read", scope.venueId, "No stock at active places for this wine", stockAsOf)],
    truncated: true };
  }
  if (title === null) return missing("wine");
  const asOf = ports.now().toISOString();
  const evidence: EvidenceRef[] = [
    evidenceRef("stock_read", scope.venueId, `No stock at active places for ${title}`, stockAsOf),
    ...approvals.map((row) => evidenceRef("catalog_approval", row.approvalId, `approved · ${wineLabel(row)}`, asOf)),
  ];
  return { data: { described: true, kind: "wine", id, title, coverageScope: STOCK_COVERAGE_SCOPE, ...unseenParts(unseen), facts: [
    { label: "on hand at active places", value: "none" },
    { label: "approved at this venue", value: "yes" },
    ...(truncated ? [] : [{ label: "approved packages", value: approvals.length }]),
    ...(unseen ? [UNSEEN_FACT] : []),
  ] }, evidence, truncated: truncated || unseen };
}

async function describeWine(ports: ToolPorts, context: ToolContext, id: string): Promise<Result> {
  const scope = scopeOf(context);
  const snapshot = await ports.stock.readStock(scope);
  assertScoped(scope, [...snapshot.lots, ...snapshot.bottles]);
  const summary = summarizeStock(snapshot, { wineId: id }, rowCap(context));
  const unseen = await unseenBottlePossible(ports, scope, snapshot, { wineId: id });
  // A bottle at an unseen place could be another vintage, so the title then names none.
  const title = wineTitle(summary.identities, !summary.truncated && !unseen);
  if (title === null) return describeApprovedWine(ports, context, id, snapshot.observedAt, unseen);
  // A group is a package at a place, so a 750 ml and a magnum on one rack are one place.
  const facts = summary.totals ? [
    { label: "sealed packages at active places", value: summary.totals.sealedPackages },
    { label: "open bottles at active places", value: summary.totals.openBottles },
    { label: "active places", value: new Set(summary.groups.map((group) => group.locationId)).size },
  ] : [{ label: "on hand at active places", value: "too many records to total here; use stock_on_hand" }];
  return { data: { described: true, kind: "wine", id, title, coverageScope: STOCK_COVERAGE_SCOPE, ...unseenParts(unseen),
    facts: [...facts, ...(unseen ? [UNSEEN_FACT] : [])] }, evidence: summary.evidence, truncated: summary.truncated || unseen };
}

async function describeDelivery(ports: ToolPorts, context: ToolContext, id: string): Promise<Result> {
  const scope = scopeOf(context);
  const { rows } = await readReceiptsConsistently(ports, scope);
  const lines = rows.filter((row) => row.receiptId === id)
    .sort((a, b) => wineLabel(a).localeCompare(wineLabel(b)) || a.packageId.localeCompare(b.packageId));
  const head = lines[0];
  if (!head) return missing("delivery");
  const shown = lines.slice(0, budgetOf(context) - (head.reversed ? 1 : 0));
  const truncated = shown.length < lines.length;
  const evidence: EvidenceRef[] = [...shown.map(lineEvidence), ...(head.reversed ? [reversalEvidence(head)] : [])];
  const facts = [
    { label: "received at", value: head.receivedAt },
    { label: "reversed", value: head.reversed ? "yes" : "no" },
    ...(head.reversed && head.reversedAt ? [{ label: "reversed at", value: head.reversedAt }] : []),
    ...(truncated ? [] : [
      { label: "wines", value: lines.length },
      { label: "packages received", value: lines.reduce((sum, row) => sum + row.packageCount, 0) },
    ]),
  ];
  return { data: { described: true, kind: "delivery", id, title: receiptName(head, context.limits.canSeeCost), facts },
    evidence, truncated };
}

export function describeEntityTool(ports: ToolPorts): AgentTool<DescribeEntityInput, DescribeEntityOutput> {
  return {
    name: "screen_describe_entity",
    description: "Describes the bottle, wine, package or delivery open on the user's screen, from this venue's records. "
      + "Takes no input: the entity comes from the screen, never from the conversation. A wine's stock "
      + `${ACTIVE_PLACES_NOTE.charAt(0).toLowerCase()}${ACTIVE_PLACES_NOTE.slice(1)} ` + STOCK_ADVISORY_NOTE + " " + TRUNCATED_NOTE,
    inputSchema,
    outputSchema,
    requires: [TOOL_CAPABILITIES.viewCatalog],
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
