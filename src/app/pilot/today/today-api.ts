import { z } from "zod";

import { proposalCostSchema, proposalListSchema, proposalViewSchema, type ProposalCost, type ProposalView } from "@/domains/agents";
import { readFetch } from "@/lib/pilot/read-fetch";

export type VenueSelection = { businessId: string; venueId: string };
const contextSchema = z.object({ businessId: z.string(), venueId: z.string(), businessName: z.string(), venueName: z.string() });
export type VenueChoice = z.infer<typeof contextSchema>;

export type ProposalLoad =
  | { kind: "loaded"; scope: VenueSelection; proposals: ProposalView[] }
  | { kind: "choices"; contexts: VenueChoice[] }
  | { kind: "signed-out" } | { kind: "denied" } | { kind: "unavailable" };

export type ActionOutcome = { kind: "done"; proposal: ProposalView } | { kind: "refused"; message: string } | { kind: "unavailable" };

const scopeSchema = z.object({ businessId: z.string(), venueId: z.string() });
const messageSchema = z.object({ message: z.string() });
const BASE = "/api/pilot/agent/proposals";

export function scopeQuery(selection?: VenueSelection): string {
  return selection ? `?businessId=${encodeURIComponent(selection.businessId)}&venueId=${encodeURIComponent(selection.venueId)}` : "";
}

export async function loadProposals(selection?: VenueSelection, signal?: AbortSignal): Promise<ProposalLoad> {
  try {
    const response = await readFetch(`${BASE}${scopeQuery(selection)}`, { signal, cache: "no-store" });
    if (response.status === 401) return { kind: "signed-out" };
    if (response.status === 403) return { kind: "denied" };
    const body: unknown = await response.json();
    if (response.status === 409) {
      const choices = z.object({ code: z.literal("pilot_context_required"), contexts: z.array(contextSchema).min(1) }).safeParse(body);
      return choices.success ? { kind: "choices", contexts: choices.data.contexts } : { kind: "unavailable" };
    }
    const parsed = z.object({ scope: scopeSchema, proposals: proposalListSchema }).safeParse(body);
    return response.ok && parsed.success ? { kind: "loaded", ...parsed.data } : { kind: "unavailable" };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { kind: "unavailable" };
  }
}

/** Posts one decision. A fault is "unavailable": retry sends the same body. */
export async function postDecision(action: "confirm" | "reject" | "undo", scope: VenueSelection, body: Record<string, string>): Promise<ActionOutcome> {
  try {
    const response = await fetch(`${BASE}/${action}${scopeQuery(scope)}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store",
    });
    const answer: unknown = await response.json();
    if (response.ok) {
      const parsed = z.object({ proposal: proposalViewSchema }).safeParse(answer);
      return parsed.success ? { kind: "done", proposal: parsed.data.proposal } : { kind: "unavailable" };
    }
    if (response.status >= 500) return { kind: "unavailable" };
    const message = messageSchema.safeParse(answer);
    return { kind: "refused", message: message.success ? message.data.message : "This action was refused." };
  } catch {
    return { kind: "unavailable" };
  }
}

/** "refused" is the server's answer about this person. "unavailable" says nothing about access, so it can be asked again. */
export type CostLoad = { kind: "loaded"; cost: ProposalCost } | { kind: "refused" } | { kind: "unavailable" };

export async function loadCost(scope: VenueSelection, proposalId: string): Promise<CostLoad> {
  try {
    const response = await readFetch(`${BASE}/cost${scopeQuery(scope)}&proposalId=${encodeURIComponent(proposalId)}`, { cache: "no-store" });
    if (response.status === 401 || response.status === 403) return { kind: "refused" };
    if (!response.ok) return { kind: "unavailable" };
    const parsed = z.object({ cost: proposalCostSchema }).safeParse(await response.json());
    return parsed.success ? { kind: "loaded", cost: parsed.data.cost } : { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  }
}
