import type { SupabaseClient } from "@supabase/supabase-js";

import { createAnyProposalDesk } from "@/adapters/agents/proposal-rpc";
import { COUNT_PROPOSAL_KIND, isProposalError } from "@/domains/agents";
import {
  countProposalText, deriveTurnIdentity, proposalText, type ConversationOwner, type TurnResult,
} from "@/domains/agents/conversation";

/**
 * The proposal this turn already made without hearing back, in a lost first
 * attempt or just now, or null when there is none. Its id is derived from the turn, so the same turn run again
 * names the same proposal. "unknown" means it couldn't be looked up: the caller
 * must then not say that nothing was prepared. The database answers a missing
 * proposal and a hidden one alike, as a permission refusal.
 */
export async function earlierProposal(
  client: SupabaseClient, owner: ConversationOwner, turn: Readonly<{ conversationId: string; turn: number }>,
): Promise<Extract<TurnResult, { kind: "proposal" }> | "unknown" | null> {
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
