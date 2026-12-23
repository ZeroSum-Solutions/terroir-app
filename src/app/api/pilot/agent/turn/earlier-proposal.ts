import type { SupabaseClient } from "@supabase/supabase-js";

import { createAnyProposalDesk } from "@/adapters/agents/proposal-rpc";
import { COUNT_PROPOSAL_KIND, isProposalError } from "@/domains/agents";
import {
  countProposalText, deriveTurnIdentity, proposalText, type ConversationOwner, type TurnResult,
} from "@/domains/agents/conversation";
import { LOOKUP_LIMIT_MS, within } from "./turn-deadline";

type FoundProposal = Extract<TurnResult, { kind: "proposal" }> | "unknown" | null;

/**
 * The proposal this turn already made without hearing back, in a lost first
 * attempt or just now, or null when there is none. Its id is derived from the turn, so the same turn run again
 * names the same proposal. "unknown" means it couldn't be looked up: the caller
 * must then not say that nothing was prepared. The database answers a missing
 * proposal and a hidden one alike, as a permission refusal.
 */
export async function earlierProposal(
  client: SupabaseClient, owner: ConversationOwner, turn: Readonly<{ conversationId: string; turn: number }>,
): Promise<FoundProposal> {
  try {
    const { proposalId } = await deriveTurnIdentity({
      place: { businessId: owner.businessId, venueId: owner.venueId }, actor: { userId: owner.userId },
      conversation: { id: turn.conversationId, turn: turn.turn },
    });
    const proposal = await createAnyProposalDesk(client).view({ businessId: owner.businessId, venueId: owner.venueId }, proposalId);
    return { kind: "proposal", proposal, text: proposal.kind === COUNT_PROPOSAL_KIND ? countProposalText(proposal) : proposalText(proposal) };
  } catch (error) {
    return isProposalError(error) && error.code === "STOCK_PERMISSION_DENIED" ? null : "unknown";
  }
}

/** The proposal this turn may have made, or "unknown" when it can't be found out in time. */
export const lookUpProposal = (client: SupabaseClient, owner: ConversationOwner, turn: Readonly<{ conversationId: string; turn: number }>): Promise<FoundProposal> =>
  within(LOOKUP_LIMIT_MS, () => earlierProposal(client, owner, turn), () => new Error("proposal_lookup_timeout")).catch(() => "unknown" as const);
