import { createProposalOnlyWriter } from "@/adapters/agents/proposal-only-client";
import { createProposalDesk } from "@/adapters/agents/proposal-rpc";
import { proposeReceiving, receivingIntentSchema } from "@/domains/agents";
import { proposalJson, withProposalScope } from "@/lib/pilot/agent-proposal-http";
import { readPilotJson } from "@/lib/pilot/request-body";
import { pilotJson } from "@/lib/pilot/scope-context";

/** Proposals for the selected venue, newest first, without cost. */
export async function GET(request: Request): Promise<Response> {
  return withProposalScope(request, async ({ client, scope }) =>
    proposalJson({ scope, proposals: await createProposalDesk(client).list(scope) }));
}

/**
 * The receiving role proposes. It runs with a writer whose transport reaches
 * only `pilot_agent_propose`; nothing here confirms or changes stock.
 */
export async function POST(request: Request): Promise<Response> {
  return withProposalScope(request, async ({ scope }) => {
    const parsed = receivingIntentSchema.safeParse(await readPilotJson(request));
    if (!parsed.success) return pilotJson("Check the proposal details.", 400);
    const proposal = await proposeReceiving(await createProposalOnlyWriter(), scope, parsed.data);
    return proposalJson({ scope, proposal });
  });
}
