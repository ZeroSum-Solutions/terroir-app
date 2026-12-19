import type { ProposalWriter, VenueScope } from "../ports";
import { isProposalError, type ProposalView } from "../proposal";
import { proposeReceiving, receivingIntentSchema, type ReceivingIntent } from "../receiving-role";
import { deriveTurnIdentity } from "./ids";
import type { TurnContext, TurnResult } from "./ports";

/**
 * The capabilities `pilot_agent_propose` (0170) checks before it records a
 * proposal: `can_receive` for a costless receive, and the private cost grant
 * (`can_receive`, `enter_cost` and `view_cost` together) for a prepared-cost
 * draft. The turn checks the same set first so a refused ask never reaches the
 * writer. The strings are the grant column names; the context builder must use
 * them.
 */
export const RECEIVE_CAPABILITIES: Record<ReceivingIntent["kind"], readonly string[]> = {
  "receive.commit": ["can_receive"],
  "receive.commit_prepared_cost": ["can_receive", "enter_cost", "view_cost"],
};

const IDENTITY_KEYS = ["proposalId", "operationKey"] as const;
const SCOPE_KEYS = ["businessId", "venueId"] as const;

type Prepared = { ok: true; intent: ReceivingIntent } | { ok: false; result: TurnResult };

const refused = (reason: Extract<TurnResult, { kind: "refused" }>["reason"]): Prepared => ({ ok: false, result: { kind: "refused", reason } });

/**
 * Turns the model's proposed intent into a receiving intent the existing role
 * accepts, or refuses it. The model may not name the proposal, may not point it
 * at another place, and may not ask for anything but a receive.
 */
async function prepareIntent(context: TurnContext, raw: unknown): Promise<Prepared> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return refused("intent_invalid");
  const fields: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  if (IDENTITY_KEYS.some((key) => key in fields)) return refused("intent_identity_supplied");
  for (const key of SCOPE_KEYS) {
    if (!(key in fields)) continue;
    if (fields[key] !== context.place[key]) return refused("scope_mismatch");
    delete fields[key];
  }
  const identity = await deriveTurnIdentity(context);
  const candidate = fields.kind === "receive.commit"
    ? { ...fields, proposalId: identity.proposalId, operationKey: identity.operationKey }
    : { ...fields, proposalId: identity.proposalId };
  const parsed = receivingIntentSchema.safeParse(candidate);
  if (!parsed.success) return refused("intent_invalid");
  const held = new Set(context.actor.capabilities);
  if (!RECEIVE_CAPABILITIES[parsed.data.kind].every((capability) => held.has(capability))) return refused("capability_missing");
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
  if (view.status === "pending") return `I proposed receiving ${what}. Nothing is in stock until you confirm it.`;
  if (view.status === "executed") return `This turn already proposed receiving ${what}, and it was confirmed.`;
  return `This turn already proposed receiving ${what}. That proposal is ${view.status}.`;
}

/** One proposal, then the turn ends. Scope comes only from the context. */
export async function proposeFromTurn(context: TurnContext, raw: unknown, writer: ProposalWriter): Promise<TurnResult> {
  const prepared = await prepareIntent(context, raw);
  if (!prepared.ok) return prepared.result;
  const scope: VenueScope = { businessId: context.place.businessId, venueId: context.place.venueId };
  let view: ProposalView;
  try {
    view = await proposeReceiving(writer, scope, prepared.intent);
  } catch (error) {
    if (isProposalError(error)) return { kind: "refused", reason: error.code };
    return { kind: "failed", reason: "proposal_unavailable" };
  }
  if (view.id !== prepared.intent.proposalId || view.businessId !== scope.businessId || view.venueId !== scope.venueId) {
    return { kind: "failed", reason: "proposal_unavailable" };
  }
  return { kind: "proposal", proposal: view, text: proposalText(view) };
}
