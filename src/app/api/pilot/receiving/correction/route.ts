import { readPilotJson, pilotBodyResponse } from "@/lib/pilot/request-body";
import { createClient } from "@/lib/supabase/server";
import { NO_STORE, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";
import { createAuthorityAdapter, type ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { createStockLedgerAdapter } from "@/adapters/pilot/receiving-ledger";
import { correct, parseCorrectionCommand, isReceivingError } from "@/domains/pilot/receiving";
import { replacementCommandSchema, replaceReceipt } from "@/domains/pilot/receiving/replace";
import { correctionSubmissionSchema, matchingCorrection, type CorrectionSubmission } from "@/domains/pilot/receiving/history";
import { noteFailure } from "@/lib/observability/note-failure";

function normalizeCorrectionSubmission(submission: CorrectionSubmission): CorrectionSubmission {
  const base = {
    ...submission,
    operationKey: submission.operationKey.toLowerCase(),
    expectedActorUserId: submission.expectedActorUserId.toLowerCase(),
    receiptId: submission.receiptId.toLowerCase(),
  };
  if (base.mode !== "replace") return base;
  return {
    ...base,
    replacement: {
      ...base.replacement,
      approvalId: base.replacement.approvalId.toLowerCase(),
      packageId: base.replacement.packageId.toLowerCase(),
    },
  };
}

/** The correction was refused before anything reached the ledger. */
const invalidCorrection = () => Response.json({ code: "STOCK_COMMAND_INVALID", message: "Check the correction details." }, { status: 400, headers: NO_STORE });

export async function POST(request: Request): Promise<Response> {
  try {
    const client: ReceivingDb = await createClient(); const resolution = await resolvePilotScope(request, client);
    if (resolution.kind === "response") return resolution.response;
    const parsed = correctionSubmissionSchema.safeParse(await readPilotJson(request));
    if (!parsed.success) return invalidCorrection();
    const submission = normalizeCorrectionSubmission(parsed.data);
    if (submission.expectedActorUserId !== resolution.actorUserId.toLowerCase()) return pilotJson("Sign in to the original account before retrying.", 403);
    const base = { actorId: resolution.actorId.toLowerCase(), businessId: resolution.context.businessId.toLowerCase(), venueId: resolution.context.venueId.toLowerCase(),
      operationKey: submission.operationKey, receiptId: submission.receiptId, reason: submission.reason, sourceRef: submission.sourceRef };
    const ports = { ledger: createStockLedgerAdapter(client), authority: createAuthorityAdapter(client) };
    const outcome = submission.mode === "reverse" ? await correct(parseCorrectionCommand(base), ports)
      : await replaceReceipt(replacementCommandSchema.parse({ ...base, ...submission.replacement }), ports);
    if (!matchingCorrection(submission, outcome.result)) throw new Error("correction_receipt_mismatch");
    return Response.json({ scope: { actorUserId: resolution.actorUserId, businessId: base.businessId, venueId: base.venueId },
      canonicalSubmission: JSON.stringify(submission), status: outcome.status, result: outcome.result }, { headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    const bodyResponse = pilotBodyResponse(error); if (bodyResponse) return bodyResponse;
    if (isReceivingError(error)) {
      if (error.code === "STOCK_PERMISSION_DENIED") return pilotJson("Correction access is not assigned.", 403);
      if (error.code === "STOCK_COMMAND_INVALID") return invalidCorrection();
      if (["STOCK_OPERATION_CONFLICT", "STOCK_ALREADY_REVERSED", "STOCK_REVERSAL_UNAVAILABLE", "STOCK_RECEIPT_UNAVAILABLE", "STOCK_APPROVAL_UNAVAILABLE"].includes(error.code)) {
        return Response.json({ code: error.code, message: "This correction was rejected. Stock may have been consumed or the original receipt is unavailable in this scope." }, { status: 409, headers: NO_STORE });
      }
    }
    return pilotJson("The correction could not be confirmed. Retry its retained identity.", 503);
  }
}
