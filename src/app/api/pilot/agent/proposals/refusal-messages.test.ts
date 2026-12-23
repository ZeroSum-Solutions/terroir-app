import { describe, expect, it } from "vitest";

import { ProposalError, type ProposalErrorCode } from "@/domains/agents";
import { proposalErrorResponse } from "@/lib/pilot/agent-proposal-http";

/**
 * The receiving refusals answer byte for byte as they did before count
 * proposals (0172): same status, same code, same sentence. A count refusal
 * that needs other words has its own code.
 */
const RECEIVING: ReadonlyArray<[ProposalErrorCode, number, string]> = [
  ["STOCK_AUTH_REQUIRED", 401, "Sign in required."],
  ["STOCK_PERMISSION_DENIED", 403, "This action is not assigned to you here."],
  ["STOCK_COMMAND_INVALID", 400, "Something in this doesn’t fit. Check the details."],
  ["AGENT_PROPOSAL_SCOPE_UNSUPPORTED", 400, "Choose a venue first."],
  ["AGENT_PROPOSAL_DIGEST_MISMATCH", 409, "This changed after you looked at it. Reload and check it again."],
  ["AGENT_PROPOSAL_CLOSED", 409, "This is already closed. Reload to see how it ended."],
  ["AGENT_PROPOSAL_ALREADY_UNDONE", 409, "This was already undone."],
  ["AGENT_PROPOSAL_NOT_EXECUTED", 409, "Only a confirmed delivery can be undone."],
  ["STOCK_APPROVAL_UNAVAILABLE", 409, "This product is no longer approved for this venue."],
  ["STOCK_OPERATION_CONFLICT", 409, "Something different was already recorded for this, so it wasn’t saved."],
  ["STOCK_ALREADY_REVERSED", 409, "This receipt was already reversed."],
  ["STOCK_RECEIPT_UNAVAILABLE", 409, "The delivery this recorded is no longer available here."],
  ["STOCK_LOCATION_UNAVAILABLE", 409, "The receiving location for this venue is not available."],
  ["STOCK_ACCOUNT_UNAVAILABLE", 409, "The stock account for this venue is not available."],
  ["STOCK_REVERSAL_UNAVAILABLE", 409, "Bottles from this receipt were already used or moved, so it cannot be undone."],
  ["STOCK_CURRENCY_MISMATCH", 409, "Not saved, and stock didn’t change: the cost isn’t in the currency this venue uses. Look in Receiving and its past receipts first, because the delivery may have been recorded since. If it isn’t there, discard the cost waiting in Receiving, then enter the delivery again with the cost in the venue’s currency."],
];

const answer = async (code: ProposalErrorCode) => {
  const response = proposalErrorResponse(new ProposalError(code));
  return { status: response.status, body: await response.text() };
};

describe("proposal refusal messages", () => {
  it.each(RECEIVING)("answers %s on a receiving path exactly as before", async (code, status, message) => {
    expect(await answer(code)).toEqual({ status, body: JSON.stringify({ code, message }) });
  });

  it("gives an undo of a count that never ran its own code and sentence", async () => {
    const code = "AGENT_COUNT_NOT_EXECUTED" as ProposalErrorCode;
    expect(await answer(code)).toEqual({ status: 409, body: JSON.stringify({ code, message: "Only a confirmed count can be undone." }) });
  });
});
