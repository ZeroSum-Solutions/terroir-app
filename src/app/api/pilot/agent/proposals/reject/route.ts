import { createAnyProposalDesk } from "@/adapters/agents/proposal-rpc";
import { rejectionSchema } from "@/domains/agents";
import { proposalJson, withProposalScope } from "@/lib/pilot/agent-proposal-http";
import { readPilotJson } from "@/lib/pilot/request-body";
import { pilotJson } from "@/lib/pilot/scope-context";

/** Rejects one pending proposal. Nothing reaches stock. */
export async function POST(request: Request): Promise<Response> {
  return withProposalScope(request, async ({ client, scope }) => {
    const parsed = rejectionSchema.safeParse(await readPilotJson(request));
    if (!parsed.success) return pilotJson("Something in this doesn’t fit. Check the details.", 400);
    return proposalJson({ scope, proposal: await createAnyProposalDesk(client).reject(scope, parsed.data) });
  });
}
