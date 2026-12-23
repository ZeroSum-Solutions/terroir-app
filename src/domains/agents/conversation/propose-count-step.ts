import type { VenueScope } from "../ports";
import {
  COUNT_PROPOSAL_KIND, countIntentSchema, isProposalError, proposeCount, type CountIntent, type CountProposalView, type CountProposalWriter,
} from "../proposal";
import { COUNT_TOOL_CAPABILITIES } from "../tools/count-proposal";
import { countedThings } from "./count-words";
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
export type OfferedCountItem = ({ kind: "bottle"; bottleId: string } | { kind: "sealed"; lotId: string; custodyLocationId: string })
  /** The wine and place, as the read itself named them. */
  & { label?: string };

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const BOTTLE_REF = new RegExp(`^bottle:(${UUID})$`, "i");
const LOT_REF = new RegExp(`^stock_lot:(${UUID})@(${UUID})$`, "i");

/**
 * The read tools whose output is a count's basis: the venue's stock read. An
 * id another tool cites (a history, a description) is never a countable item,
 * even in the same `bottle:` or `stock_lot:` form.
 */
export const COUNT_BASIS_TOOLS: readonly string[] = ["stock_on_hand"];

/**
 * Every countable item a validated output of a `COUNT_BASIS_TOOLS` read cites
 * in an `evidenceIds` list,
 * the data the model is shown: `bottle:<bottleId>` (the stock read lists open
 * bottles only) and `stock_lot:<lotId>@<locationId>`, the lot and its place in
 * one string, so a lot is never paired with a place it was not read at. An
 * item with any id in the call's own input (`asked`, lower-case JSON text) is
 * skipped, as for receiving pairs.
 */
export function countItemsIn(tool: string, data: unknown, asked: string, into: OfferedCountItem[]): void {
  if (COUNT_BASIS_TOOLS.includes(tool)) collectCountItems(data, asked, into);
}

function collectCountItems(data: unknown, asked: string, into: OfferedCountItem[]): void {
  if (Array.isArray(data)) {
    for (const item of data) collectCountItems(item, asked, into);
    return;
  }
  if (typeof data !== "object" || data === null) return;
  const record = data as Record<string, unknown>;
  if (Array.isArray(record.evidenceIds)) {
    const named = typeof record.wine === "string" && typeof record.place === "string"
      ? { label: `${record.wine}${typeof record.packageKind === "string" ? ` (${record.packageKind.replaceAll("_", "-")})` : ""}, ${record.place}` } : {};
    for (const ref of record.evidenceIds) {
      if (typeof ref !== "string") continue;
      const bottle = BOTTLE_REF.exec(ref);
      const lot = LOT_REF.exec(ref);
      if (bottle) {
        const bottleId = canonicalId(bottle[1]);
        if (!asked.includes(bottleId)) into.push({ kind: "bottle", bottleId, ...named });
      } else if (lot) {
        const lotId = canonicalId(lot[1]);
        const custodyLocationId = canonicalId(lot[2]);
        if (!asked.includes(lotId) && !asked.includes(custodyLocationId)) into.push({ kind: "sealed", lotId, custodyLocationId, ...named });
      }
    }
  }
  for (const value of Object.values(record)) collectCountItems(value, asked, into);
}

const keyOf = (item: OfferedCountItem | CountIntent["items"][number] | CountProposalView["items"][number]) => (item.kind === "bottle" ? `b:${canonicalId(item.bottleId)}`
  : `s:${canonicalId(item.lotId)}@${canonicalId(item.custodyLocationId)}`);

/** The intent's items with every id in canonical form, so a replay in another case binds the same proposal. */
function canonicalItems(items: CountIntent["items"]): CountIntent["items"] {
  return items.map((item) => (item.kind === "bottle" ? { ...item, bottleId: canonicalId(item.bottleId) }
    : { ...item, lotId: canonicalId(item.lotId), custodyLocationId: canonicalId(item.custodyLocationId) }));
}

/** How a proposal that can no longer be confirmed ended. A delivery goes out of date for its wine or draft, a count for its stock. */
export function endedText(status: string, changed = "Stock"): string {
  if (status === "rejected") return "It was rejected, so stock didn’t change.";
  if (status === "stale") return `${changed} changed before it was confirmed, so it wasn’t saved.`;
  return "It couldn’t be saved, so stock didn’t change.";
}

/** A sentence built from the stored count proposal, never from model text. */
export function countProposalText(view: CountProposalView): string {
  const { summary } = view;
  const what = `a count of ${countedThings(summary)}`;
  if (view.undoState === "undone") return `This message already led to ${what}. It was confirmed and then undone, so that count was reversed.`;
  if (view.status === "pending") return `Here’s ${what} to check. Nothing in stock changes until you confirm it.`;
  if (view.status === "executed") return `This message already led to ${what}, and it was confirmed.`;
  return `This message already led to ${what}. ${endedText(view.status)}`;
}

/**
 * The stored basis names a wine without its producer, vintage or size (0172), so a new count also says which
 * wine the read found under the stored ids. Left out unless every stored item has a name.
 */
function countedNames({ items, summary }: CountProposalView, offered: readonly OfferedCountItem[]): string {
  const labels = new Map(offered.map((item) => [keyOf(item), item.label]));
  const names = items.map((item) => {
    const label = labels.get(keyOf(item));
    return label && `${label} (${item.kind === "bottle" ? `open bottle ${item.bottleId.slice(-6)}` : `sealed, delivery ${item.lotId.slice(-6)}`})`;
  });
  return names.length === summary.itemCount && names.length <= 5 && names.every(Boolean) ? ` It’s for ${names.join("; ")}.` : "";
}

type Refused = Extract<TurnResult, { kind: "refused" }>;
/** Every refusal from this step is marked as a count, so the person reads count wording (messages.ts). */
const refused = (reason: Refused["reason"], missingCapabilities?: string[]): Refused => ({
  kind: "refused", reason, proposalKind: COUNT_PROPOSAL_KIND, ...(missingCapabilities ? { missingCapabilities } : {}),
});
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
  const missing = COUNT_CAPABILITIES.filter((capability) => !held.has(capability));
  if (missing.length > 0) return refused("capability_missing", missing);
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
    if (isProposalError(error)) return refused(error.code);
    return unavailable;
  }
  if (view.kind !== COUNT_PROPOSAL_KIND || canonicalId(view.id) !== intent.proposalId || canonicalId(view.businessId) !== scope.businessId
    || view.venueId === null || canonicalId(view.venueId) !== scope.venueId) {
    return unavailable;
  }
  return { kind: "proposal", proposal: view, text: countProposalText(view) + (view.status === "pending" ? countedNames(view, offered) : "") };
}
