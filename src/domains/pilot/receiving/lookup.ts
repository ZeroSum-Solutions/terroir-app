import type { ApprovedCatalogPort, ApprovedCatalogRow, PilotScope } from "./types";

/**
 * Acceptance case 1: product lookup over the approved catalog projection.
 *
 * Exactly one canonical-identity match may be confirmed. Anything else —
 * several rows sharing an identity, or a query that only matched loosely — is
 * returned as `ambiguous`, which blocks confirmation. The domain never picks a
 * candidate on the operator's behalf, and never looks outside the scope the
 * caller supplied.
 */

export type LookupCandidate = ApprovedCatalogRow & {
  /** The normalized identity string this row was matched on. */
  canonicalIdentity: string;
};

export type AmbiguityReason = "duplicate_identity" | "no_exact_identity";

export type LookupResult =
  | { kind: "exact"; confirmable: true; candidate: LookupCandidate }
  | { kind: "ambiguous"; confirmable: false; reason: AmbiguityReason; candidates: LookupCandidate[] }
  | { kind: "not_found"; confirmable: false };

export type LookupQuery = {
  scope: PilotScope;
  text: string;
};

export type LookupPorts = {
  catalog: ApprovedCatalogPort;
};

/** Renders `vintage_kind`/`vintage_year` as one identity token. */
function vintageToken(row: ApprovedCatalogRow): string {
  if (row.vintageKind === "year" && row.vintageYear !== null) return String(row.vintageYear);
  return row.vintageKind === "non_vintage" ? "nv" : "unknown";
}

/**
 * Lowercase, de-accent, split digit/letter runs ("750ml" -> "750 ml") and
 * collapse every other character to a single space. Two spellings that differ
 * only in punctuation, accents or casing normalize to the same identity.
 */
export function normalizeIdentityText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/(\d)([a-z])/g, "$1 $2")
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * One name without case, accents and punctuation, but with the letters of every script, which the lookup leaves out.
 * Compare the producer and the wine apart: "Hill" with "Farm Red" is not "Hill Farm" with "Red", though the lookup finds one for the other.
 */
export function nameLetters(name: string): string {
  return name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
}

/** The canonical identity of an approved row: producer, wine, vintage, volume. */
export function canonicalIdentityOf(row: ApprovedCatalogRow): string {
  return normalizeIdentityText(
    `${row.producerName} ${row.wineName} ${vintageToken(row)} ${row.volumeMl} ml`,
  );
}

function tokensOf(value: string): string[] {
  return value.length === 0 ? [] : value.split(" ");
}

/** Every query token must prefix some identity token. */
function matchesLoosely(identity: string, queryTokens: string[]): boolean {
  const identityTokens = tokensOf(identity);
  return queryTokens.every((token) =>
    identityTokens.some((candidate) => candidate.startsWith(token)));
}

export async function lookupApprovedProduct(
  query: LookupQuery,
  ports: LookupPorts,
): Promise<LookupResult> {
  const normalizedQuery = normalizeIdentityText(query.text);
  if (normalizedQuery.length === 0) return { kind: "not_found", confirmable: false };

  const rows = await ports.catalog.listApproved(query.scope);

  // Defensive: a port that over-returns must not widen the caller's scope.
  const candidates: LookupCandidate[] = rows
    .filter((row) =>
      row.businessId === query.scope.businessId && row.venueId === query.scope.venueId)
    .map((row) => ({ ...row, canonicalIdentity: canonicalIdentityOf(row) }));

  const exact = candidates.filter((row) => row.canonicalIdentity === normalizedQuery);
  if (exact.length === 1) return { kind: "exact", confirmable: true, candidate: exact[0] };
  if (exact.length > 1) {
    return { kind: "ambiguous", confirmable: false, reason: "duplicate_identity", candidates: exact };
  }

  const queryTokens = tokensOf(normalizedQuery);
  const loose = candidates.filter((row) => matchesLoosely(row.canonicalIdentity, queryTokens));
  if (loose.length === 0) return { kind: "not_found", confirmable: false };
  return { kind: "ambiguous", confirmable: false, reason: "no_exact_identity", candidates: loose };
}
