import type { Decision, ProposalCost, ProposalKind, ProposalView, Rejection, UndoRequest } from "./proposal";

export type VenueScope = { businessId: string; venueId: string };

/** What a role hands to the writer: one proposal, nothing else. */
export type ProposalDraft =
  | {
    kind: Extract<ProposalKind, "receive.commit">;
    id: string;
    agentRole: string;
    payload: { approvalId: string; packageId: string; packageCount: string; sourceRef: string; operationKey: string };
  }
  | {
    kind: Extract<ProposalKind, "receive.commit_prepared_cost">;
    id: string;
    agentRole: string;
    payload: { draftId: string; revision: number };
  };

/**
 * The only capability role code receives. Its adapter sits on a client whose
 * transport can reach `pilot_agent_propose` and nothing else, so a role cannot
 * read rows, confirm, undo or reach any other table even by mistake.
 */
export interface ProposalWriter {
  propose(scope: VenueScope, draft: ProposalDraft): Promise<ProposalView>;
}

/** Person actions. Never handed to role code. */
export interface ProposalDesk {
  list(scope: VenueScope): Promise<ProposalView[]>;
  confirm(scope: VenueScope, decision: Decision): Promise<ProposalView>;
  reject(scope: VenueScope, decision: Rejection): Promise<ProposalView>;
  undo(scope: VenueScope, request: UndoRequest): Promise<ProposalView>;
  readCost(scope: VenueScope, proposalId: string): Promise<ProposalCost>;
}
