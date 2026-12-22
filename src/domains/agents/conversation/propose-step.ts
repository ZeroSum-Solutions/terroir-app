import type { VenueScope } from "../ports";
import { COUNT_PROPOSAL_KIND, isProposalError, type ProposalView } from "../proposal";
import { proposeReceiving, receivingIntentSchema, type ReceivingIntent } from "../receiving-role";
import { canonicalId, deriveTurnIdentity, type TurnIdentity } from "./ids";
import type { TurnContext, TurnInput, TurnResult } from "./ports";
import { endedText, proposeCountFromTurn, type OfferedCountItem } from "./propose-count-step";

/**
 * The capabilities `pilot_agent_propose` (0170) checks before it records a
 * proposal: `can_receive` for a costless receive, and the private cost grant
 * for a prepared-cost draft. The turn checks the same set first so a refused
 * ask never reaches the writer. The strings are the grant column names.
 *
 * DEPENDENCY: the private cost grant is `can_receive`, `enter_cost` and
 * `view_cost` on ONE covering grant (0164 lines 84-87; 0170 line 136), not
 * spread over several. This flat check is right only
 * because the context builder takes `actor.capabilities` from a single grant
 * (a venue grant wins over a business-wide one). Never build that list as a
 * union of grants: two partial grants would pass here and be refused later.
 */
export const RECEIVE_CAPABILITIES: Record<ReceivingIntent["kind"], readonly string[]> = {
  "receive.commit": ["can_receive"],
  "receive.commit_prepared_cost": ["can_receive", "enter_cost", "view_cost"],
};

const IDENTITY_KEYS = ["proposalId", "operationKey"] as const;
const SCOPE_KEYS = ["businessId", "venueId"] as const;

type Prepared = { ok: true; intent: ReceivingIntent } | { ok: false; result: TurnResult };

/**
 * An (approval, package) pair, canonical, that a tool's output held in one
 * object earlier in this turn. A receive may name only such a pair: never ids
 * from the person's text, the history or the model's own tool arguments. A
 * prepared-cost intent names a draft, not a pair; 0170 binds it to the
 * caller's own prepared draft.
 */
export type OfferedPair = { approvalId: string; packageId: string };

const refused = (reason: Extract<TurnResult, { kind: "refused" }>["reason"]) => ({ ok: false as const, result: { kind: "refused" as const, reason } });

type Screened = { ok: true; fields: Record<string, unknown>; identity: TurnIdentity } | { ok: false; result: TurnResult };

/**
 * The checks every kind shares: the intent is a plain object, the model may
 * not name the proposal or its operation, and any place it names must be the
 * context's own. Scope keys are dropped; the turn derives the identity.
 */
async function screenIntent(context: Readonly<TurnContext>, raw: unknown): Promise<Screened> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return refused("intent_invalid");
  const fields: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  if (IDENTITY_KEYS.some((key) => key in fields)) return refused("intent_identity_supplied");
  for (const key of SCOPE_KEYS) {
    if (!(key in fields)) continue;
    if (typeof fields[key] !== "string" || canonicalId(fields[key] as string) !== canonicalId(context.place[key])) return refused("scope_mismatch");
    delete fields[key];
  }
  return { ok: true, fields, identity: await deriveTurnIdentity(context) };
}

/**
 * Turns screened fields into a receiving intent the existing role accepts, or
 * refuses it. Anything but a receive (or the count kind, handled apart) is invalid.
 */
function prepareReceive(context: Readonly<TurnContext>, fields: Record<string, unknown>, identity: TurnIdentity, offered: readonly OfferedPair[]): Prepared {
  const candidate = fields.kind === "receive.commit"
    ? { ...fields, proposalId: identity.proposalId, operationKey: identity.operationKey }
    : { ...fields, proposalId: identity.proposalId };
  const parsed = receivingIntentSchema.safeParse(candidate);
  if (!parsed.success) return refused("intent_invalid");
  const held = new Set(context.actor.capabilities);
  if (!RECEIVE_CAPABILITIES[parsed.data.kind].every((capability) => held.has(capability))) return refused("capability_missing");
  // The ids must be one pair a tool returned in this turn: a valid approved pair the model never read is still refused.
  if (parsed.data.kind === "receive.commit") {
    const approvalId = canonicalId(parsed.data.approvalId);
    const packageId = canonicalId(parsed.data.packageId);
    if (!offered.some((pair) => pair.approvalId === approvalId && pair.packageId === packageId)) return refused("intent_ids_not_looked_up");
  }
  return { ok: true, intent: parsed.data };
}

function plural(count: string | null, unit: string): string {
  if (count === null) return `the prepared ${unit}s`;
  return `${count} ${unit}${count === "1" ? "" : "s"}`;
}

/** A sentence built from the stored proposal, never from model text. */
export function proposalText(view: ProposalView): string {
  const { summary } = view;
  const vintage = summary.vintageKind === "year" && summary.vintageYear !== null ? ` ${summary.vintageYear}` : "";
  const wine = summary.wineName ? `${summary.wineName}${vintage}` : "the selected wine";
  const what = `${plural(summary.packageCount, summary.packageKind ?? "package")} of ${wine}`;
  if (view.undoState === "undone") return `This message already led to a delivery of ${what}. It was confirmed and then undone, so that stock was reversed.`;
  if (view.status === "pending") return `Here’s a delivery of ${what} to check. Nothing is in stock until you confirm it.`;
  if (view.status === "executed") return `This message already led to a delivery of ${what}, and it was confirmed.`;
  return `This message already led to a delivery of ${what}. ${endedText(view.status, "The wine or its draft")}`;
}

/**
 * One proposal, then the turn ends. Scope comes only from the context. A
 * receive may name only `offered` pairs; an exact count only `counted` items.
 */
export async function proposeFromTurn(
  context: Readonly<TurnContext>, raw: unknown, writer: TurnInput["writer"], offered: readonly OfferedPair[],
  counted: readonly OfferedCountItem[] = [],
): Promise<TurnResult> {
  const screened = await screenIntent(context, raw);
  if (!screened.ok) return screened.result;
  if (screened.fields.kind === COUNT_PROPOSAL_KIND) return proposeCountFromTurn(context, screened.fields, screened.identity, writer, counted);
  const prepared = prepareReceive(context, screened.fields, screened.identity, offered);
  if (!prepared.ok) return prepared.result;
  const scope: VenueScope = { businessId: canonicalId(context.place.businessId), venueId: canonicalId(context.place.venueId) };
  let view: ProposalView;
  try {
    view = await proposeReceiving(writer, scope, prepared.intent);
  } catch (error) {
    if (isProposalError(error)) return { kind: "refused", reason: error.code };
    return { kind: "failed", reason: "proposal_unavailable" };
  }
  if (canonicalId(view.id) !== prepared.intent.proposalId || canonicalId(view.businessId) !== scope.businessId
    || view.venueId === null || canonicalId(view.venueId) !== scope.venueId) {
    return { kind: "failed", reason: "proposal_unavailable" };
  }
  return { kind: "proposal", proposal: view, text: proposalText(view) };
}
