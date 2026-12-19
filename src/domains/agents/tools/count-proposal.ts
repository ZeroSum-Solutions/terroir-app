import { z } from "zod";

import { scopeOf, type ToolContext } from "./context";
import { ToolRefusal, toolUuid, type AgentTool, type EvidenceRef, type ToolResult } from "./contract";
import { evidenceRef, wineLabel } from "./labels";
import { assertScoped, type StockReadPort, type StockSnapshot } from "./ports";

/**
 * The count proposal tool (0172): the model proposes an exact count from chat,
 * a person confirms, rejects or undoes it on the proposal card. It is not a
 * read tool and is never registered in the read registry (`createToolRegistry`
 * refuses any effect but "read"); the turn that wires it calls it directly.
 *
 * The basis is the venue's stock read, the same snapshot `stock_on_hand`
 * answers from. Each counted item must be one that read returned: an open
 * bottle by id, or a sealed lot at a place. The model never names the
 * proposal, the operation, the business or the venue; the caller supplies the
 * turn's identity and the scope comes from the context. The database then
 * freezes its own basis (counted quantity plus the post-state versions) and
 * refuses as stale at confirmation if anything moved.
 */

export const COUNT_PROPOSAL_TOOL = "propose_exact_count";

/** The database checks both before it records a count (0172): count, and see the catalog. */
export const COUNT_TOOL_CAPABILITIES = ["can_count", "can_view_catalog"] as const;

const MAX_ML = 999_999_999;

const inputSchema = z.strictObject({
  items: z.array(z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("bottle"), bottleId: toolUuid, countedRemainingMl: z.number().int().min(0).max(MAX_ML) }),
    z.strictObject({ kind: z.literal("sealed"), lotId: toolUuid, locationId: toolUuid, countedPackages: z.number().int().min(0).max(1000) }),
  ])).min(1).max(100),
});
export type CountProposalInput = z.infer<typeof inputSchema>;

const outputSchema = z.strictObject({
  proposalId: toolUuid,
  status: z.enum(["pending", "executed", "rejected", "failed", "stale"]),
  itemCount: z.number().int().min(1).max(100),
  undoRestoresWithNewBottles: z.boolean(),
});
export type CountProposalOutput = z.infer<typeof outputSchema>;

/** The tool's contract: a read tool's shape with the one effect the read registry refuses. */
export type ProposeTool<I, O> = Omit<AgentTool<I, O>, "effect"> & { effect: "propose" };

/** One counted item as the proposal binds it (the shape `countIntentSchema` in `../proposal` reads). */
export type CountedItem =
  | { kind: "bottle"; bottleId: string; countedRemainingMl: number }
  | { kind: "sealed"; lotId: string; custodyLocationId: string; countedPackages: number };

/**
 * The propose-only writer, seen from the tool. `countProposalPort` in
 * `../proposal` builds it over the propose-only client; `itemUnavailable` is
 * the database's AGENT_COUNT_ITEM_UNAVAILABLE refusal, every other refusal throws.
 */
export interface CountProposalPort {
  propose(scope: { businessId: string; venueId: string }, request: { proposalId: string; operationKey: string; items: CountedItem[] }):
    Promise<{ ok: true; proposal: CountProposalOutput } | { ok: false; reason: "item_unavailable" }>;
}

export type CountProposalDeps = {
  stock: StockReadPort;
  writer: CountProposalPort;
  /** The turn's own ids, stable across a retry of the same turn. */
  identity(context: ToolContext): Promise<{ proposalId: string; operationKey: string }>;
};

const DESCRIPTION = "Propose an exact count of items the stock read returned: an open bottle by id with the millilitres "
  + "left, or a sealed lot at a place with the packages there. A person confirms, rejects or undoes it; nothing "
  + "changes stock until they confirm. Count only items read this turn.";

const lower = (value: string) => value.toLowerCase();

/** Each counted item, matched to the row the stock read returned, or a refusal. */
function matchItems(snapshot: StockSnapshot, items: CountProposalInput["items"]): { items: CountedItem[]; evidence: EvidenceRef[] } {
  const matched: CountedItem[] = [];
  const evidence: EvidenceRef[] = [];
  const unread = () => new ToolRefusal("invalid_input", "Count only open bottles and sealed lots the stock read returned.");
  for (const item of items) {
    if (item.kind === "bottle") {
      const row = snapshot.bottles.find((b) => lower(b.bottleId) === lower(item.bottleId) && b.status === "open");
      if (!row) throw unread();
      if (item.countedRemainingMl > row.capacityMl) throw new ToolRefusal("invalid_input", "A bottle cannot hold more than its capacity.");
      matched.push({ kind: "bottle", bottleId: lower(row.bottleId), countedRemainingMl: item.countedRemainingMl });
      evidence.push(evidenceRef("bottle", row.bottleId, `open, ${row.remainingMl} of ${row.capacityMl} ml · ${wineLabel(row.identity)} · `
        + row.locationLabel, snapshot.observedAt));
    } else {
      const row = snapshot.lots.find((l) => lower(l.lotId) === lower(item.lotId) && lower(l.locationId) === lower(item.locationId));
      if (!row) throw unread();
      matched.push({ kind: "sealed", lotId: lower(row.lotId), custodyLocationId: lower(row.locationId), countedPackages: item.countedPackages });
      evidence.push(evidenceRef("stock_lot", `${lower(row.lotId)}/${lower(row.locationId)}`,
        `${row.packageCount} sealed · ${wineLabel(row.identity)} · ${row.locationLabel}`, snapshot.observedAt));
    }
  }
  return { items: matched, evidence };
}

export function countProposalTool(deps: CountProposalDeps): ProposeTool<CountProposalInput, CountProposalOutput> {
  return {
    name: COUNT_PROPOSAL_TOOL,
    description: DESCRIPTION,
    inputSchema,
    outputSchema,
    requires: [...COUNT_TOOL_CAPABILITIES],
    effect: "propose",
    async run(context, input): Promise<ToolResult<CountProposalOutput>> {
      const held = new Set(context.actor.capabilities);
      if (!COUNT_TOOL_CAPABILITIES.every((capability) => held.has(capability))) throw new ToolRefusal("forbidden");
      const parsed = inputSchema.safeParse(input);
      if (!parsed.success) throw new ToolRefusal("invalid_input", "The tool input does not match its schema.");
      const scope = scopeOf(context);
      const snapshot = await deps.stock.readStock(scope);
      assertScoped(scope, [...snapshot.lots, ...snapshot.bottles]);
      const { items, evidence } = matchItems(snapshot, parsed.data.items);
      const { proposalId, operationKey } = await deps.identity(context);
      const answer = await deps.writer.propose({ businessId: scope.businessId, venueId: scope.venueId }, { proposalId, operationKey, items });
      if (!answer.ok) throw new ToolRefusal("stock_changed", "An item changed or cannot be counted here now. Read the stock again.");
      const data = outputSchema.safeParse(answer.proposal);
      if (!data.success) throw new ToolRefusal("invalid_output");
      return { data: data.data, evidence, truncated: false };
    },
  };
}
