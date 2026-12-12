import { z } from "zod";

import type { ProposalWriter, VenueScope } from "./ports";
import { agentId, sourceRefSchema, type ProposalView } from "./proposal";

/**
 * The receiving role: turns one receiving intent into one proposal.
 *
 * Role code imports only this domain. It gets a `ProposalWriter` and nothing
 * else (src/test/contracts/agent-role-boundary.test.ts holds that line), so
 * the most it can do is ask. A person decides on /pilot/today.
 */
export const RECEIVING_ROLE = "receiving";

export const receivingIntentSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("receive.commit"),
    proposalId: agentId,
    operationKey: agentId,
    approvalId: agentId,
    packageId: agentId,
    packageCount: z.string().regex(/^[1-9][0-9]{0,9}$/).refine((value) => Number(value) <= 2147483647),
    sourceRef: sourceRefSchema,
  }),
  z.strictObject({
    kind: z.literal("receive.commit_prepared_cost"),
    proposalId: agentId,
    draftId: agentId,
    revision: z.number().int().min(1).max(2147483647),
  }),
]);
export type ReceivingIntent = z.infer<typeof receivingIntentSchema>;

export async function proposeReceiving(writer: ProposalWriter, scope: VenueScope, intent: ReceivingIntent): Promise<ProposalView> {
  if (intent.kind === "receive.commit") {
    const { approvalId, packageId, packageCount, sourceRef, operationKey } = intent;
    return writer.propose(scope, { kind: intent.kind, id: intent.proposalId, agentRole: RECEIVING_ROLE,
      payload: { approvalId, packageId, packageCount, sourceRef, operationKey } });
  }
  return writer.propose(scope, { kind: intent.kind, id: intent.proposalId, agentRole: RECEIVING_ROLE,
    payload: { draftId: intent.draftId, revision: intent.revision } });
}
