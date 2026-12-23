import { createProposalOnlyWriter } from "@/adapters/agents/proposal-only-client";

import { handleTurn } from "./handle-turn";

/** One assistant turn for the selected venue. The rules are in handle-turn.ts. Its only write goes through the propose-only writer named here. */
export async function POST(request: Request): Promise<Response> {
  return handleTurn(request, createProposalOnlyWriter);
}
