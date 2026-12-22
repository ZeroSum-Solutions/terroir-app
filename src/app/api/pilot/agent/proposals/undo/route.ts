import { createAnyProposalDesk } from "@/adapters/agents/proposal-rpc";
import { undoSchema } from "@/domains/agents";
import { proposalJson, withProposalScope } from "@/lib/pilot/agent-proposal-http";
import { readPilotJson } from "@/lib/pilot/request-body";
import { pilotJson } from "@/lib/pilot/scope-context";

/** Undoes an executed proposal: a receipt through the real receipt reversal, a count through a compensating exact count. */
export async function POST(request: Request): Promise<Response> {
  return withProposalScope(request, async ({ client, scope }) => {
    const parsed = undoSchema.safeParse(await readPilotJson(request));
    if (!parsed.success) return pilotJson("Something in this doesn’t fit. Check the details.", 400);
    return proposalJson({ scope, proposal: await createAnyProposalDesk(client).undo(scope, parsed.data) });
  });
}
