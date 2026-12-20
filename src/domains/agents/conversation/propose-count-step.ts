import type { VenueScope } from "../ports";
import {
  COUNT_PROPOSAL_KIND, countIntentSchema, isProposalError, proposeCount, type CountIntent, type CountProposalView, type CountProposalWriter,
} from "../proposal";
import { COUNT_TOOL_CAPABILITIES } from "../tools/count-proposal";
import { canonicalId, type TurnIdentity } from "./ids";
import type { TurnContext, TurnInput, TurnResult } from "./ports";

/**
 * The exact count half of a turn's propose step (0172). It holds the receive
 * path's guarantees: identity and scope come from the context (the shared
 * screen in propose-step.ts strips and checks them first), the actor holds
 * every capability the count needs, every id names an item a read tool
 * returned in this turn, and the reply is built from the stored view.
 *
 * DEPENDENCY: `can_count` and `can_view_catalog` are checked as one flat set,
 * the same single-grant rule as `RECEIVE_CAPABILITIES`: the context builder
 * takes `actor.capabilities` from ONE covering grant. Never build that list as
 * a union of grants.
 */
export const COUNT_CAPABILITIES: readonly string[] = COUNT_TOOL_CAPABILITIES;

/**
 * One countable item, canonical, that a tool's output in this turn held in
 * one value: an open bottle by id, or a sealed lot at one place. A count may
 * name only such items: never ids from the person's text, the history or the
 * model's own tool arguments.
 */
export type OfferedCountItem = { kind: "bottle"; bottleId: string } | { kind: "sealed"; lotId: string; custodyLocationId: string };

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const BOTTLE_REF = new RegExp(`^bottle:(${UUID})$`, "i");
const LOT_REF = new RegExp(`^stock_lot:(${UUID})@(${UUID})$`, "i");

/**
 * Every countable item a validated tool output cites in an `evidenceIds` list,
 * the data the model is shown: `bottle:<bottleId>` (the stock read lists open
 * bottles only) and `stock_lot:<lotId>@<locationId>`, the lot and its place in
 * one string, so a lot is never paired with a place it was not read at. An
 * item with any id in the call's own input (`asked`, lower-case JSON text) is
 * skipped, as for receiving pairs.
 */
export function countItemsIn(data: unknown, asked: string, into: OfferedCountItem[]): void {
  if (Array.isArray(data)) {
    for (const item of data) countItemsIn(item, asked, into);
    return;
  }
  if (typeof data !== "object" || data === null) return;
  const record = data as Record<string, unknown>;
  if (Array.isArray(record.evidenceIds)) {
    for (const ref of record.evidenceIds) {
      if (typeof ref !== "string") continue;
      const bottle = BOTTLE_REF.exec(ref);
      const lot = LOT_REF.exec(ref);
      if (bottle) {
        const bottleId = canonicalId(bottle[1]);
        if (!asked.includes(bottleId)) into.push({ kind: "bottle", bottleId });
      } else if (lot) {
        const lotId = canonicalId(lot[1]);
        const custodyLocationId = canonicalId(lot[2]);
        if (!asked.includes(lotId) && !asked.includes(custodyLocationId)) into.push({ kind: "sealed", lotId, custodyLocationId });
      }
    }
  }
  for (const value of Object.values(record)) countItemsIn(value, asked, into);
}

const keyOf = (item: OfferedCountItem | CountIntent["items"][number]) => (item.kind === "bottle" ? `b:${canonicalId(item.bottleId)}`
  : `s:${canonicalId(item.lotId)}@${canonicalId(item.custodyLocationId)}`);

/** The intent's items with every id in canonical form, so a replay in another case binds the same proposal. */
function canonicalItems(items: CountIntent["items"]): CountIntent["items"] {
  return items.map((item) => (item.kind === "bottle" ? { ...item, bottleId: canonicalId(item.bottleId) }
    : { ...item, lotId: canonicalId(item.lotId), custodyLocationId: canonicalId(item.custodyLocationId) }));
}

const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"}`;

/** A sentence built from the stored count proposal, never from model text. */
export function countProposalText(view: CountProposalView): string {
  const { summary } = view;
  const parts = [summary.bottleCount > 0 ? plural(summary.bottleCount, "open bottle") : null,
    summary.sealedCount > 0 ? plural(summary.sealedCount, "sealed lot") : null].filter((part) => part !== null);
  const what = `an exact count of ${plural(summary.itemCount, "item")}${parts.length > 0 ? ` (${parts.join(", ")})` : ""}`;
  if (view.undoState === "undone") return `This turn already proposed ${what}. It was confirmed and then undone, so that count was reversed.`;
  if (view.status === "pending") return `I proposed ${what}. Nothing in stock changes until you confirm it.`;
  if (view.status === "executed") return `This turn already proposed ${what}, and it was confirmed.`;
  return `This turn already proposed ${what}. That proposal is ${view.status}.`;
}

const refused = (reason: Extract<TurnResult, { kind: "refused" }>["reason"]): TurnResult => ({ kind: "refused", reason });
const unavailable: TurnResult = { kind: "failed", reason: "proposal_unavailable" };

/**
 * One count proposal from fields the shared screen already cleared of
 * identity and scope keys. Checks run in the receive path's order: schema,
 * capability, then looked-up ids; the writer is reached only after all three.
 */
export async function proposeCountFromTurn(
  context: Readonly<TurnContext>, fields: Readonly<Record<string, unknown>>, identity: TurnIdentity, writer: TurnInput["writer"],
  offered: readonly OfferedCountItem[],
): Promise<TurnResult> {
  const parsed = countIntentSchema.safeParse({ ...fields, proposalId: identity.proposalId, operationKey: identity.operationKey });
  if (!parsed.success) return refused("intent_invalid");
  const held = new Set(context.actor.capabilities);
  if (!COUNT_CAPABILITIES.every((capability) => held.has(capability))) return refused("capability_missing");
  // Every item must be one a tool returned in this turn: a real item the model never read is still refused.
  const read = new Set(offered.map(keyOf));
  if (!parsed.data.items.every((item) => read.has(keyOf(item)))) return refused("intent_ids_not_looked_up");
  // A writer without the count half cannot record one: fail closed before any call.
  if (typeof writer.proposeCount !== "function") return unavailable;
  const scope: VenueScope = { businessId: canonicalId(context.place.businessId), venueId: canonicalId(context.place.venueId) };
  const intent: CountIntent = { ...parsed.data, items: canonicalItems(parsed.data.items) };
  let view: CountProposalView;
  try {
    view = await proposeCount(writer as CountProposalWriter, scope, intent);
  } catch (error) {
    if (isProposalError(error)) return { kind: "refused", reason: error.code };
    return unavailable;
  }
  if (view.kind !== COUNT_PROPOSAL_KIND || canonicalId(view.id) !== intent.proposalId || canonicalId(view.businessId) !== scope.businessId
    || view.venueId === null || canonicalId(view.venueId) !== scope.venueId) {
    return unavailable;
  }
  return { kind: "proposal", proposal: view, text: countProposalText(view) };
}
