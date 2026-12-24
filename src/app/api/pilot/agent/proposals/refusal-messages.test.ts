import { describe, expect, it } from "vitest";

import { ProposalError, type ProposalErrorCode } from "@/domains/agents";
import { proposalErrorResponse } from "@/lib/pilot/agent-proposal-http";

/**
 * The receiving refusals keep their status, code and exact sentence. Since 0172
 * a confirmed count of the same bottles also blocks a receipt's undo, so that
 * sentence names it. A count refusal that needs other words has its own code.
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
  ["STOCK_REVERSAL_UNAVAILABLE", 409, "Bottles from this receipt were already used, moved or counted, so it cannot be undone. If a confirmed count includes them, undo that count first."],
];

const answer = async (code: ProposalErrorCode) => {
  const response = proposalErrorResponse(new ProposalError(code));
  return { status: response.status, body: await response.text() };
};

describe("proposal refusal messages", () => {
  it.each(RECEIVING)("answers %s on a receiving path with its exact sentence", async (code, status, message) => {
    expect(await answer(code)).toEqual({ status, body: JSON.stringify({ code, message }) });
  });

  it("gives an undo of a count that never ran its own code and sentence", async () => {
    const code = "AGENT_COUNT_NOT_EXECUTED" as ProposalErrorCode;
    expect(await answer(code)).toEqual({ status: 409, body: JSON.stringify({ code, message: "Only a confirmed count can be undone." }) });
  });

  it("gives a count onto a taken-back delivery its own code and sentence, as a refusal and not a fault", async () => {
    const code = "PHYSICAL_COUNT_DELIVERY_REVERSED" as ProposalErrorCode;
    expect(await answer(code)).toEqual({ status: 409, body: JSON.stringify({ code, message: "A delivery in this count was taken back or replaced, so bottles can’t be added to it. Count again without it." }) });
  });
});
