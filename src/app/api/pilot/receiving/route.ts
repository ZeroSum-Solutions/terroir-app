import { readPilotJson, pilotBodyResponse, PilotBodyError } from "@/lib/pilot/request-body";
import { createAuthorityAdapter, type ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { createStockLedgerAdapter, readCommittedBalance } from "@/adapters/pilot/receiving-ledger";
import { isReceivingError, parseReceiveCommand, receive } from "@/domains/pilot/receiving";
import type { ReceivingErrorCode } from "@/domains/pilot/receiving";
import { canReceiveCost, commitPreparedCost } from "@/adapters/pilot/receiving-cost";
import { currencyRefusalMessage } from "@/adapters/pilot/receiving-currency";
import { CURRENCY_REFUSAL_CODE } from "@/domains/pilot/receiving/currency-refusal";
import { preparedCostSubmissionSchema } from "@/domains/pilot/receiving/cost-contract";
import { receiptSubmissionSchema } from "@/domains/pilot/receiving/review-draft";
import { createClient } from "@/lib/supabase/server";
import { NO_STORE, PILOT_UUID, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";
import { noteFailure } from "@/lib/observability/note-failure";

/**
 * Acceptance cases 2 and 3: confirm one reviewed receipt, at most once.
 *
 * The actor and the business/venue come from the session and from canonical
 * RLS-derived context, never from the body — `receiveCommandSchema` is strict
 * and the resolved values are written last, so a body key that names one is an
 * invalid command rather than a way in. The idempotency key is the client's,
 * and `pilot_commit_receipt` binds it to the canonical payload: the same key
 * with different details is refused, not absorbed.
 *
 * Authority is decided three times over and the last one is the only one that
 * counts — the pre-flight grant read here, RLS on every relation, and the RPC's
 * own `for update` recheck inside the transaction.
 */

/** Denial and fault messages never describe what exists in another context. */
const UNAVAILABLE = "Pilot data is temporarily unavailable.";

const CONFLICT_BODY = {
  code: "stock_operation_conflict",
  message: "This request was already submitted with different details.",
};

function rejection(code: ReceivingErrorCode): Response {
  if (code === "STOCK_OPERATION_CONFLICT") {
    return Response.json(CONFLICT_BODY, { status: 409, headers: NO_STORE });
  }
  if (code === "STOCK_PERMISSION_DENIED") return pilotJson("Pilot access is not assigned.", 403);
  if (code === "STOCK_COMMAND_INVALID") {
    return pilotJson("Check the product, quantity and reference, then try again.", 400);
  }
  // The words stay general, but the code lets the screen open the row again: the ledger looks for the
  // operation key before the approval, so this answer proves that nothing is in stock under the key.
  if (code === "STOCK_APPROVAL_UNAVAILABLE") return Response.json({ code: "stock_approval_unavailable", message: UNAVAILABLE }, { status: 503, headers: NO_STORE });
  // Every other ledger code — receipt, reversal, balance, history —
  // is reported as unavailability. Which one it was is not the operator's to see.
  return pilotJson(UNAVAILABLE, 503);
}

export async function POST(request: Request): Promise<Response> {
  let currencyRefused: (() => Promise<string>) | null = null;
  try {
    const client: ReceivingDb = await createClient();
    const resolution = await resolvePilotScope(request, client);
    if (resolution.kind === "response") return resolution.response;

    const { businessId, venueId } = resolution.context;
    const body: unknown = await readPilotJson(request);
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      return rejection("STOCK_COMMAND_INVALID");
    }

    const { expectedActorUserId, costRecord, cost, ...details } = body as Record<string, unknown>;
    if (expectedActorUserId !== undefined) {
      const expectedActor = PILOT_UUID.safeParse(expectedActorUserId);
      if (!expectedActor.success) return rejection("STOCK_COMMAND_INVALID");
      if (expectedActor.data.toLowerCase() !== resolution.actorUserId.toLowerCase()) {
        return pilotJson("Sign in again before retrying this receipt.", 403);
      }
    }
    const wire = costRecord !== undefined ? receiptSubmissionSchema.safeParse(body) : null;
    if ((wire && !wire.success) || (cost != null && costRecord === undefined)) return rejection("STOCK_COMMAND_INVALID");
    const costSubmission = wire?.success ? wire.data : null;
    const costValue = costSubmission?.cost;
    currencyRefused = () => currencyRefusalMessage(client, { businessId, venueId }, costValue?.currency ?? null);
    const command = parseReceiveCommand({
      ...details,
      cost: costValue ? { costMinor: costValue.costMinor, currency: costValue.currency } : cost ?? null,
      // public.actors.id, not auth.users.id: the ledger hashes
      // `actor := scope_internal.current_actor_id()` into position 4 of its
      // canonical payload (0153:548,563), so the domain must bind the same row id.
      actorId: resolution.actorId,
      businessId,
      venueId,
      unitKind: "package",
    });
    const costScope = { actorUserId: resolution.actorUserId, businessId, venueId };
    if (costSubmission && !await canReceiveCost(client, costScope, resolution.actorId)) return pilotJson("Pilot access is not assigned.", 403);
    const preparedSubmission = costSubmission ? { ...costSubmission } : null;
    if (preparedSubmission) delete preparedSubmission.costRecord;
    const snapshot = preparedSubmission ? preparedCostSubmissionSchema.safeParse(preparedSubmission) : null;
    if (snapshot && !snapshot.success) return rejection("STOCK_COMMAND_INVALID");
    const outcome = costSubmission?.costRecord && snapshot?.success
      ? await commitPreparedCost(client, costScope, costSubmission.costRecord,
        snapshot.data)
      : await receive(command, { ledger: createStockLedgerAdapter(client), authority: createAuthorityAdapter(client) });


    const receiptIdentity = PILOT_UUID.safeParse(outcome.result.receiptId);
    // The shared RPC permits null receipt_id for reverse operations only. A receive
    // always mints a UUID; replay retains that same immutable result (0153:585,626).
    if (outcome.result.kind !== "receive" || !receiptIdentity.success) {
      throw new Error("Receive acknowledgement has no valid receipt identity");
    }
    const receiptId = receiptIdentity.data;
    const balance = await readCommittedBalance(client, { businessId, venueId }, receiptId);

    if (costSubmission) {
      const final = await resolvePilotScope(request, client);
      if (final.kind === "response") return final.response;
      if (final.actorUserId !== resolution.actorUserId || final.actorId !== resolution.actorId
        || final.context.businessId !== businessId || final.context.venueId !== venueId
        || !await canReceiveCost(client, costScope, final.actorId)) return pilotJson("Pilot access is not assigned.", 403);
    }

    const submission = costSubmission ?? receiptSubmissionSchema.parse({ operationKey: command.operationKey, approvalId: command.approvalId,
      packageId: command.packageId, packageCount: command.packageCount, packageVolumeMl: command.packageVolumeMl,
      sourceRef: command.sourceRef, expectedActorUserId: resolution.actorUserId });
    return Response.json({
      canonicalSubmission: JSON.stringify(submission),
      scope: { ...resolution.context, actorUserId: resolution.actorUserId },
      status: outcome.status,
      receipt: {
        operationKey: outcome.result.operationKey,
        receiptId,
        eventIds: outcome.result.eventIds,
        committedAt: outcome.result.committedAt,
      },
      balance,
    }, { status: 200, headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    if (error instanceof PilotBodyError && error.reason === "invalid") return rejection("STOCK_COMMAND_INVALID");
    const bodyResponse = pilotBodyResponse(error); if (bodyResponse) return bodyResponse;
    if (isReceivingError(error) && error.code === "STOCK_CURRENCY_MISMATCH" && currencyRefused) {
      return Response.json({ code: CURRENCY_REFUSAL_CODE, message: await currencyRefused() }, { status: 400, headers: NO_STORE });
    }
    if (isReceivingError(error)) return rejection(error.code);
    // Generic to the client; the cause (transport, RPC result shape, read-back)
    // is only diagnosable from here. No identifiers or secrets in the log.
    console.error("[pilot/receiving] commit failed", errorSummary(error));
    return pilotJson(UNAVAILABLE, 503);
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
