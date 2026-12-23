import { createProposalOnlyWriter } from "@/adapters/agents/proposal-only-client";
import { createAnyProposalDesk, createProposalDesk } from "@/adapters/agents/proposal-rpc";
import { COUNT_PROPOSAL_KIND, agentId, countIntentSchema, proposeCount, proposeReceiving, receivingIntentSchema } from "@/domains/agents";
import { proposalJson, withProposalScope } from "@/lib/pilot/agent-proposal-http";
import { readPilotJson } from "@/lib/pilot/request-body";
import { pilotJson } from "@/lib/pilot/scope-context";
import { withCountIdentities } from "./count-identities";

/**
 * Proposals for the selected venue, newest first, without cost. With no
 * filter the list is receiving-only, as before 0172. `kind=count.commit` lists
 * count summaries; `proposalId=` reads one proposal with its full basis and,
 * for a count, which wine each counted item is.
 */
export async function GET(request: Request): Promise<Response> {
  return withProposalScope(request, async ({ client, scope }) => {
    const params = new URL(request.url).searchParams;
    const kind = params.get("kind");
    const id = params.get("proposalId");
    if (kind !== null && id !== null) return pilotJson("Something in this doesn’t fit. Check the details.", 400);
    if (id !== null) {
      const parsed = agentId.safeParse(id);
      if (!parsed.success) return pilotJson("Something in this doesn’t fit. Check the details.", 400);
      const proposal = await createAnyProposalDesk(client).view(scope, parsed.data);
      return proposalJson({ scope, proposal: await withCountIdentities(client, scope, proposal) });
    }
    if (kind !== null) {
      if (kind !== COUNT_PROPOSAL_KIND) return pilotJson("Something in this doesn’t fit. Check the details.", 400);
      const { proposals, skipped } = await createAnyProposalDesk(client).listByKind(scope, [COUNT_PROPOSAL_KIND]);
      return proposalJson({ scope, proposals, skipped });
    }
    return proposalJson({ scope, proposals: await createProposalDesk(client).list(scope) });
  });
}

/**
 * The receiving and count roles propose. They run with a writer whose transport
 * reaches only `pilot_agent_propose`; nothing here confirms or changes stock.
 */
export async function POST(request: Request): Promise<Response> {
  return withProposalScope(request, async ({ scope }) => {
    const body = await readPilotJson(request);
    if (body !== null && typeof body === "object" && (body as { kind?: unknown }).kind === COUNT_PROPOSAL_KIND) {
      const count = countIntentSchema.safeParse(body);
      if (!count.success) return pilotJson("Something in this doesn’t fit. Check the details.", 400);
      return proposalJson({ scope, proposal: await proposeCount(await createProposalOnlyWriter(), scope, count.data) });
    }
    const parsed = receivingIntentSchema.safeParse(body);
    if (!parsed.success) return pilotJson("Something in this doesn’t fit. Check the details.", 400);
    const proposal = await proposeReceiving(await createProposalOnlyWriter(), scope, parsed.data);
    return proposalJson({ scope, proposal });
  });
}
