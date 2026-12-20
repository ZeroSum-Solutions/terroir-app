import type { SupabaseClient } from "@supabase/supabase-js";

import type { CountProposalWriter, ProposalWriter } from "@/domains/agents";
import { requireSupabasePublicConfig } from "@/lib/supabase/config";
import { createClientWithTransport } from "@/lib/supabase/server";

import { createProposalWriter } from "./proposal-rpc";

export const PROPOSE_RPC_PATH = "/rest/v1/rpc/pilot_agent_propose";

export class ProposalOnlyTransportError extends Error {
  constructor() {
    super("proposal_only_transport_refused");
    this.name = "ProposalOnlyTransportError";
  }
}

function requestParts(input: RequestInfo | URL, init?: RequestInit): { url: URL; method: string } {
  if (input instanceof Request) return { url: new URL(input.url), method: (init?.method ?? input.method).toUpperCase() };
  return { url: new URL(input instanceof URL ? input.href : input), method: (init?.method ?? "GET").toUpperCase() };
}

/**
 * A transport that reaches exactly one endpoint: POST to the propose RPC on the
 * configured Supabase origin. Every other request (table reads, other RPCs,
 * Auth, Storage, another host) is refused before it leaves the process.
 *
 * The session is still the person's own, so the database applies the person's
 * grants: this narrows what agent code can attempt, it does not widen what the
 * person may do.
 */
export function proposalOnlyFetch(supabaseUrl: string, base: typeof fetch = fetch): typeof fetch {
  const allowed = new URL(PROPOSE_RPC_PATH, supabaseUrl);
  return async (input, init) => {
    const { url, method } = requestParts(input, init);
    if (method !== "POST" || url.origin !== allowed.origin || url.pathname !== allowed.pathname || url.search !== "") {
      throw new ProposalOnlyTransportError();
    }
    return base(input, init);
  };
}

/** The writer role code receives (receiving drafts and counts). Built per request from the caller's cookies. */
export async function createProposalOnlyWriter(): Promise<ProposalWriter & CountProposalWriter> {
  const config = requireSupabasePublicConfig();
  const client = await createClientWithTransport(proposalOnlyFetch(config.url));
  return createProposalWriter(client as unknown as SupabaseClient);
}
