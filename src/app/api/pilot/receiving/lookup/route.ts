import { createApprovedCatalogAdapter, type ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { lookupApprovedProduct } from "@/domains/pilot/receiving";
import type { LookupCandidate, LookupResult } from "@/domains/pilot/receiving";
import { createClient } from "@/lib/supabase/server";
import { NO_STORE, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";
import { noteFailure } from "@/lib/observability/note-failure";

/**
 * Acceptance case 1: scoped product lookup over the approved catalog.
 *
 * Ambiguity is an ANSWER, not a fault — the route returns it with 200 and
 * `confirmable: false`, and the operator is told to resolve it. Only an exact
 * single canonical-identity match is confirmable. The domain decides that; this
 * route only carries the question in and the verdict out.
 */

const MAX_QUERY_LENGTH = 200;
/** Matches the receiving UI renders as a grid of cards; more is a "refine" prompt, not a longer list. */
const MAX_CANDIDATES = 25;

function byIdentityThenApproval(a: LookupCandidate, b: LookupCandidate): number {
  if (a.canonicalIdentity !== b.canonicalIdentity) return a.canonicalIdentity < b.canonicalIdentity ? -1 : 1;
  if (a.approvalId !== b.approvalId) return a.approvalId < b.approvalId ? -1 : 1;
  return 0;
}

function candidateDto(candidate: LookupCandidate) {
  return {
    approvalId: candidate.approvalId,
    packageId: candidate.packageId,
    producerName: candidate.producerName,
    wineName: candidate.wineName,
    vintageKind: candidate.vintageKind,
    vintageYear: candidate.vintageYear,
    packageKind: candidate.packageKind,
    volumeMl: candidate.volumeMl,
    countryCode: candidate.countryCode,
    canonicalIdentity: candidate.canonicalIdentity,
  };
}

function resultDto(result: LookupResult) {
  if (result.kind === "exact") {
    return { kind: result.kind, confirmable: true, candidate: candidateDto(result.candidate) };
  }
  if (result.kind === "ambiguous") {
    const shown = [...result.candidates].sort(byIdentityThenApproval).slice(0, MAX_CANDIDATES);
    return {
      kind: result.kind,
      confirmable: false,
      reason: result.reason,
      // Ambiguity stays non-confirmable however many rows are cut: the client
      // learns the true count and must refine, never pick from a truncated list.
      candidates: shown.map(candidateDto),
      duplicates: shown.map((candidate) => candidate.approvalId).filter((id) => result.duplicates.includes(id)),
      truncated: result.candidates.length > MAX_CANDIDATES,
      totalCandidates: result.candidates.length,
    };
  }
  return { kind: result.kind, confirmable: false };
}

function requestedQuery(request: Request): string | null {
  const values = new URL(request.url).searchParams.getAll("q");
  if (values.length !== 1) return null;
  const text = values[0].trim();
  if (text.length === 0 || text.length > MAX_QUERY_LENGTH) return null;
  return text;
}

export async function GET(request: Request): Promise<Response> {
  try {
    const client: ReceivingDb = await createClient();
    const resolution = await resolvePilotScope(request, client);
    if (resolution.kind === "response") return resolution.response;

    const text = requestedQuery(request);
    if (text === null) return pilotJson("Enter a product to look up.", 400);

    const { businessId, venueId } = resolution.context;
    const result = await lookupApprovedProduct(
      { scope: { businessId, venueId }, text },
      { catalog: createApprovedCatalogAdapter(client) },
    );
    return Response.json({
      scope: { ...resolution.context, actorUserId: resolution.actorUserId },
      query: text,
      result: resultDto(result),
    }, { status: 200, headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    console.error("[pilot/receiving/lookup] lookup failed", errorSummary(error));
    return pilotJson("Pilot data is temporarily unavailable.", 503);
  }
}

/** Bounded log fields only: never the message, which may carry identifiers. */
function errorSummary(error: unknown): { name: string; code: string | null } {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return {
      name: /^[A-Za-z]{1,40}$/.test(error.name) ? error.name : "Error",
      code: typeof code === "string" && /^(?:[A-Z][A-Z0-9_]{0,39}|PGRST\d{1,4}|\d{5})$/.test(code) ? code : null,
    };
  }
  return { name: typeof error, code: null };
}
