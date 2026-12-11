/**
 * Shared vocabulary for the pilot receiving domain.
 *
 * Every name here mirrors the stock ledger contract in
 * `supabase/migrations/0153_stock_ledger.sql` and the approved-catalog
 * projection `public.pilot_v1_approved_catalog` from `0151_pilot_scope_identity.sql`,
 * camel-cased for TypeScript. The domain owns no SQL and no generated types; it
 * only speaks the ledger's language so the eventual adapter is a rename-free
 * mapping.
 */

/** A business/venue pair. Authority over it is decided upstream, never here. */
export type PilotScope = {
  businessId: string;
  venueId: string;
};

/** `public.pilot_releases.vintage_kind`. */
export type VintageKind = "unknown" | "non_vintage" | "year";

/** One row of the approved-catalog projection, scoped to a single venue. */
export type ApprovedCatalogRow = {
  approvalId: string;
  businessId: string;
  venueId: string;
  packageId: string;
  packageKind: string;
  volumeMl: number;
  releaseId: string;
  vintageKind: VintageKind;
  vintageYear: number | null;
  wineId: string;
  wineName: string;
  producerId: string;
  producerName: string;
  countryCode: string | null;
};

/**
 * Read side of the approved catalog. The adapter reads
 * `pilot_v1_approved_catalog` as the authenticated actor; RLS, not this port,
 * is the authority boundary.
 */
export type ApprovedCatalogPort = {
  listApproved(scope: PilotScope): Promise<ApprovedCatalogRow[]>;
};

/**
 * The capabilities `0153_stock_ledger.sql` adds to `scope_grants`
 * (`can_receive`, `can_correct`, `enter_cost`) plus the pre-existing
 * `view_cost`. The RPC rechecks them inside its transaction; the domain
 * enforces the decision a port hands it and never looks one up.
 */
export type ReceivingCapability = "can_receive" | "can_correct" | "enter_cost" | "view_cost";

export type AuthorityRequest = {
  actorId: string;
  businessId: string;
  venueId: string;
  required: ReceivingCapability[];
};

export type AuthorityDecision = { allowed: boolean };

export type AuthorityPort = {
  decide(request: AuthorityRequest): Promise<AuthorityDecision>;
};
