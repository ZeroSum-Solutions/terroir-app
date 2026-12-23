import { z } from "zod";
import { readFetch } from "@/lib/pilot/read-fetch";
import type { ReceiptCost } from "@/domains/pilot/receiving/cost";
import { receiptSubmissionSchema } from "@/domains/pilot/receiving/review-draft";

/**
 * The receiving client's view of its three HTTP endpoints.
 *
 * Every response is parsed before it is rendered: a body that does not match
 * the contract becomes the generic unavailable state rather than a half-drawn
 * screen. Messages shown to the operator come from the server, which is the
 * only party that knows what may be said.
 */

const UUID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

export const UNAVAILABLE_MESSAGE = "The pilot is temporarily unavailable. Try again in a moment.";

const scopeSchema = z.object({
  actorUserId: UUID.optional(),
  businessId: UUID,
  businessName: z.string(),
  venueId: UUID,
  venueName: z.string(),
  role: z.string(),
});

export type PilotScopeView = z.infer<typeof scopeSchema>;

const contextRequiredSchema = z.object({
  code: z.literal("pilot_context_required"),
  contexts: z.array(scopeSchema),
});

const candidateSchema = z.object({
  approvalId: UUID,
  packageId: UUID,
  producerName: z.string(),
  wineName: z.string(),
  vintageKind: z.enum(["unknown", "non_vintage", "year"]),
  vintageYear: z.number().int().nullable(),
  packageKind: z.string(),
  volumeMl: z.number().int().min(50).max(30_000),
  countryCode: z.string().nullable(),
  canonicalIdentity: z.string(),
});

export type LookupCandidateView = z.infer<typeof candidateSchema>;

const lookupResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("exact"), confirmable: z.literal(true), candidate: candidateSchema }),
  z.object({
    kind: z.literal("ambiguous"),
    confirmable: z.literal(false),
    reason: z.enum(["duplicate_identity", "no_exact_identity"]),
    candidates: z.array(candidateSchema),
    truncated: z.boolean().optional(),
    totalCandidates: z.number().int().nonnegative().optional(),
    /** Approval ids of shown wines that the whole catalog lists more than once. */
    duplicates: z.array(UUID).default([]),
  }),
  z.object({ kind: z.literal("not_found"), confirmable: z.literal(false) }),
]);

export type LookupResultView = z.infer<typeof lookupResultSchema>;

/**
 * True when the ambiguous list on screen is not the whole match set. The server
 * cuts the list at 25 rows and the client must refine, never pick from it. A
 * `totalCandidates` above the rows shown counts too, so an inconsistent payload
 * that omits `truncated` still fails closed.
 */
export function isTruncatedLookup(result: LookupResultView | null): boolean {
  return result?.kind === "ambiguous"
    && (result.truncated === true || (result.totalCandidates ?? 0) > result.candidates.length);
}

/**
 * Whether the person may choose this wine from the answer on screen. A wine the catalog lists twice can't be told from
 * its copy, also when a short search shows it among others.
 */
export function canChoose(result: LookupResultView | null, wine: LookupCandidateView): boolean {
  if (result?.kind === "exact") return result.candidate.approvalId === wine.approvalId;
  return result?.kind === "ambiguous" && result.reason === "no_exact_identity" && !isTruncatedLookup(result) && !isListedTwice(result, wine);
}
export function isListedTwice(result: LookupResultView | null, wine: LookupCandidateView): boolean {
  return result?.kind === "ambiguous" && (result.reason === "duplicate_identity" || (result.duplicates ?? []).includes(wine.approvalId)
    || result.candidates.filter((item) => item.canonicalIdentity === wine.canonicalIdentity).length > 1);
}
/** Asks the catalog about a wine chosen earlier: a copy may have been added since. An answer that doesn't come is no proof, and the save itself then says so. */
export async function isListedTwiceNow(scope: PilotScopeView, wine: LookupCandidateView): Promise<boolean> {
  return saysListedTwice(await lookupProduct(scope, wine.canonicalIdentity), wine);
}
/** True when an answer about this wine shows a second entry of it. */
export function saysListedTwice(outcome: LookupOutcome, wine: LookupCandidateView): boolean {
  return outcome.kind === "result" && outcome.result.kind === "ambiguous" && outcome.result.candidates.some((item) => item.canonicalIdentity === wine.canonicalIdentity) && isListedTwice(outcome.result, wine);
}
export const LISTED_TWICE = "The catalog lists this wine more than once, so it can’t be chosen here. Ask an owner to merge the copies.";

const authenticatedScopeSchema = scopeSchema.extend({ actorUserId: UUID });
const lookupBodySchema = z.object({ scope: authenticatedScopeSchema, result: lookupResultSchema });

const receiptBodySchema = z.object({
  canonicalSubmission: z.string(),
  scope: authenticatedScopeSchema,
  status: z.literal("committed"),
  receipt: z.object({
    operationKey: UUID,
    receiptId: UUID,
    committedAt: z.string().datetime({ offset: true }),
  }),
  balance: z.object({
    lotId: UUID,
    packageCount: z.number().int().nonnegative(),
    packageVolumeMl: z.number().int().min(50).max(30_000),
    receivedAt: z.string().datetime({ offset: true }),
  }).nullable(),
});

export type ReceiptView = z.infer<typeof receiptBodySchema>;

const catalogBodySchema = z.object({ scope: authenticatedScopeSchema });

export type ContextState =
  | { kind: "loading" }
  | { kind: "signed-out" }
  | { kind: "denied" }
  | { kind: "unavailable" }
  | { kind: "context-required"; contexts: PilotScopeView[] }
  | { kind: "ready"; scope: PilotScopeView };

function scopeQuery(context?: { businessId: string; venueId: string }, extra = ""): string {
  const base = context
    ? `?businessId=${encodeURIComponent(context.businessId)}&venueId=${encodeURIComponent(context.venueId)}`
    : "";
  return extra ? `${base}${base ? "&" : "?"}${extra}` : base;
}

async function contextFrom(response: Response): Promise<ContextState | null> {
  if (response.status === 401) return { kind: "signed-out" };
  if (response.status === 403) return { kind: "denied" };
  if (response.status === 409) {
    const parsed = contextRequiredSchema.safeParse(await response.json().catch(() => null));
    return parsed.success
      ? { kind: "context-required", contexts: parsed.data.contexts }
      : { kind: "unavailable" };
  }
  return null;
}

/**
 * Establishes the venue this operator is receiving into, through the pilot's
 * existing context endpoint. Receiving never invents a scope of its own.
 */
export async function loadReceivingContext(
  context?: { businessId: string; venueId: string },
): Promise<ContextState> {
  try {
    const response = await readFetch(`/api/pilot/catalog${scopeQuery(context, "limit=1")}`, {
      method: "GET",
      cache: "no-store",
    });
    const resolved = await contextFrom(response);
    if (resolved) return resolved;
    if (!response.ok) return { kind: "unavailable" };
    const parsed = catalogBodySchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success || (context
      && (parsed.data.scope.businessId !== context.businessId
        || parsed.data.scope.venueId !== context.venueId))) {
      return { kind: "unavailable" };
    }
    return { kind: "ready", scope: parsed.data.scope };
  } catch {
    return { kind: "unavailable" };
  }
}

export type LookupOutcome =
  | { kind: "result"; result: LookupResultView }
  | { kind: "context"; state: ContextState }
  | { kind: "error"; message: string };

export async function lookupProduct(
  scope: PilotScopeView,
  text: string,
): Promise<LookupOutcome> {
  try {
    const query = `${scopeQuery(scope)}&q=${encodeURIComponent(text)}`;
    const response = await readFetch(`/api/pilot/receiving/lookup${query}`, {
      method: "GET",
      cache: "no-store",
    });
    const resolved = await contextFrom(response);
    if (resolved) return { kind: "context", state: resolved };
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) return { kind: "error", message: messageOf(body) };
    const parsed = lookupBodySchema.safeParse(body);
    return parsed.success && parsed.data.scope.businessId === scope.businessId
      && parsed.data.scope.venueId === scope.venueId
      && parsed.data.scope.actorUserId === scope.actorUserId
      ? { kind: "result", result: parsed.data.result }
      : { kind: "error", message: UNAVAILABLE_MESSAGE };
  } catch {
    return { kind: "error", message: UNAVAILABLE_MESSAGE };
  }
}

function messageOf(body: unknown): string {
  const parsed = z.object({ message: z.string() }).safeParse(body);
  return parsed.success ? parsed.data.message : UNAVAILABLE_MESSAGE;
}

export type SubmitOutcome =
  | { kind: "recorded"; receipt: ReceiptView }
  | { kind: "conflict"; message: string }
  | { kind: "context"; state: ContextState }
  /** `refused` is set when the server said a definite no: the details are invalid, or the approval is gone. */
  | { kind: "error"; message: string; refused?: "invalid" | "not_approved" };

export type ReceiptSubmission = {
  operationKey: string;
  approvalId: string;
  packageId: string;
  packageCount: number;
  packageVolumeMl: number;
  sourceRef: string;
  expectedActorUserId?: string;
  cost?: ReceiptCost | null;
  costRecord?: { id: string; revision: number };
};

export async function submitReceipt(
  scope: PilotScopeView,
  submission: ReceiptSubmission,
): Promise<SubmitOutcome> {
  try {
    const response = await fetch(`/api/pilot/receiving${scopeQuery(scope)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify(submission),
    });
    const body: unknown = await response.json().catch(() => null);
    if (response.status === 409) {
      const conflict = z.object({ code: z.literal("stock_operation_conflict"), message: z.string() })
        .safeParse(body);
      if (conflict.success) return { kind: "conflict", message: conflict.data.message };
      const context = contextRequiredSchema.safeParse(body);
      return context.success
        ? { kind: "context", state: { kind: "context-required", contexts: context.data.contexts } }
        : { kind: "error", message: UNAVAILABLE_MESSAGE };
    }
    // 401/403 are context answers here for the same reason they are in
    // `contextFrom`: the operator has lost the session or the scope, and the
    // screen must say so rather than render a submit-shaped failure. It is
    // spelled out instead of delegated because the 409 branch above has
    // already consumed the body.
    if (response.status === 401) return { kind: "context", state: { kind: "signed-out" } };
    if (response.status === 403) return { kind: "context", state: { kind: "denied" } };
    if (response.status === 400) return { kind: "error", message: messageOf(body), refused: "invalid" };
    if (response.status === 503 && z.object({ code: z.literal("stock_approval_unavailable") }).safeParse(body).success) return { kind: "error", message: messageOf(body), refused: "not_approved" };
    if (!response.ok) return { kind: "error", message: messageOf(body) };
    const parsed = receiptBodySchema.safeParse(body);
    if (!parsed.success || parsed.data.canonicalSubmission !== JSON.stringify(receiptSubmissionSchema.parse({ ...submission, expectedActorUserId: scope.actorUserId })) || parsed.data.receipt.operationKey !== submission.operationKey
      || parsed.data.scope.businessId !== scope.businessId || parsed.data.scope.venueId !== scope.venueId
      || parsed.data.scope.actorUserId !== scope.actorUserId
      || (submission.expectedActorUserId !== undefined && parsed.data.scope.actorUserId !== submission.expectedActorUserId)
      || (parsed.data.balance !== null && parsed.data.balance.packageVolumeMl !== submission.packageVolumeMl)) {
      return { kind: "error", message: UNAVAILABLE_MESSAGE };
    }
    return { kind: "recorded", receipt: parsed.data };
  } catch {
    return { kind: "error", message: UNAVAILABLE_MESSAGE };
  }
}
