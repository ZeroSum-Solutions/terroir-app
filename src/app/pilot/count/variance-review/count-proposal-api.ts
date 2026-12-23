import { z } from "zod";
import { readFetch } from "@/lib/pilot/read-fetch";

import {
  COUNT_PROPOSAL_KIND,
  countProposalSummarySchema,
  countProposalViewSchema,
  proposalFailureMessage,
  type CountProposalSummary,
  type CountProposalView,
} from "@/domains/agents";

export type VenueSelection = { businessId: string; venueId: string };
const scopeSchema = z.object({ businessId: z.string(), venueId: z.string() });
const contextSchema = z.object({
  businessId: z.string(), venueId: z.string(), businessName: z.string(), venueName: z.string(),
});
export type VenueChoice = z.infer<typeof contextSchema>;

export type CountProposalListLoad =
  | { kind: "loaded"; scope: VenueSelection; proposals: CountProposalSummary[]; skipped: number }
  | { kind: "choices"; contexts: VenueChoice[] }
  | { kind: "signed-out" }
  | { kind: "denied" }
  | { kind: "unavailable" };

export type CountProposalDetailLoad =
  | { kind: "loaded"; scope: VenueSelection; proposal: CountProposalView }
  | { kind: "signed-out" }
  | { kind: "denied" }
  | { kind: "unavailable" };

export type CountActionOutcome =
  | { kind: "done"; proposal: CountProposalView }
  | { kind: "refused"; code: string | null; message: string; isStale: boolean }
  | { kind: "unavailable" };

const BASE = "/api/pilot/agent/proposals";
const refusalSchema = z.object({ code: z.string().optional(), message: z.string().optional() });
export const STALE_VERSION_CODES = new Set<string>([
  "AGENT_COUNT_BASIS_CHANGED",
  "AGENT_PROPOSAL_DIGEST_MISMATCH",
  "AGENT_PROPOSAL_CLOSED",
  "AGENT_PROPOSAL_ALREADY_UNDONE",
  "AGENT_COUNT_UNDO_UNAVAILABLE",
]);

export function buildProposalQuery(selection?: VenueSelection, extra?: Record<string, string>): string {
  const params = new URLSearchParams();
  if (extra) {
    for (const [key, value] of Object.entries(extra)) params.set(key, value);
  }
  if (selection) {
    params.set("businessId", selection.businessId);
    params.set("venueId", selection.venueId);
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

/** Lists count proposals (`kind=count.commit`) for the selected venue. */
export async function loadCountProposals(
  selection?: VenueSelection,
  signal?: AbortSignal,
): Promise<CountProposalListLoad> {
  try {
    const query = buildProposalQuery(selection, { kind: COUNT_PROPOSAL_KIND });
    const response = await readFetch(`${BASE}${query}`, { signal, cache: "no-store" });
    if (response.status === 401) return { kind: "signed-out" };
    if (response.status === 403) return { kind: "denied" };
    const body: unknown = await response.json();
    if (response.status === 409) {
      const choices = z.object({ code: z.literal("pilot_context_required"), contexts: z.array(contextSchema).min(1) }).safeParse(body);
      return choices.success ? { kind: "choices", contexts: choices.data.contexts } : { kind: "unavailable" };
    }
    const parsed = z.object({
      scope: scopeSchema,
      proposals: z.array(countProposalSummarySchema),
      skipped: z.number().int().min(0).default(0),
    }).safeParse(body);
    return response.ok && parsed.success ? { kind: "loaded", ...parsed.data } : { kind: "unavailable" };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { kind: "unavailable" };
  }
}

/** Loads one count proposal with its full frozen expected/observed basis (`proposalId=`). */
export async function loadCountProposal(
  scope: VenueSelection,
  proposalId: string,
  signal?: AbortSignal,
): Promise<CountProposalDetailLoad> {
  try {
    const query = buildProposalQuery(scope, { proposalId });
    const response = await readFetch(`${BASE}${query}`, { signal, cache: "no-store" });
    if (response.status === 401) return { kind: "signed-out" };
    if (response.status === 403) return { kind: "denied" };
    if (!response.ok) return { kind: "unavailable" };
    const parsed = z.object({ scope: scopeSchema, proposal: countProposalViewSchema }).safeParse(await response.json());
    return parsed.success ? { kind: "loaded", ...parsed.data } : { kind: "unavailable" };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { kind: "unavailable" };
  }
}

/** Posts confirm, reject, or undo for a count proposal. */
export async function postCountDecision(
  action: "confirm" | "reject" | "undo",
  scope: VenueSelection,
  body: Record<string, string>,
): Promise<CountActionOutcome> {
  try {
    const response = await fetch(`${BASE}/${action}${buildProposalQuery(scope)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    const answer: unknown = await response.json();
    if (response.ok) {
      const parsed = z.object({ proposal: countProposalViewSchema }).safeParse(answer);
      return parsed.success ? { kind: "done", proposal: parsed.data.proposal } : { kind: "unavailable" };
    }
    if (response.status >= 500) return { kind: "unavailable" };
    const refused = refusalSchema.safeParse(answer);
    const code = refused.success && refused.data.code ? refused.data.code : null;
    const message = refused.success && refused.data.message
      ? refused.data.message
      : code
        ? proposalFailureMessage(code)
        : "This count action was refused.";
    const isStale = code !== null && STALE_VERSION_CODES.has(code);
    return { kind: "refused", code, message, isStale };
  } catch {
    return { kind: "unavailable" };
  }
}
