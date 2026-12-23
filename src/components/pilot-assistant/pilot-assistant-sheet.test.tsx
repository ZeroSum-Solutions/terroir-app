import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BUSINESS, PROPOSAL, VENUE, WINE_IDENTITY, countProposalRead, countProposalSummary, countProposalView, countResult, executedResult, proposalView,
} from "@/domains/agents/proposal-view.test-helper";
import { wineLabel } from "@/domains/agents/tools/labels";
import { jsonResponse, splitChatList } from "./chat-fetch.test-helper";
import { PilotAssistantSheet, type PilotAssistantSheetProps } from "./pilot-assistant-sheet";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const VENUE_B = "20000000-0000-0000-0000-000000000002";
const CONV_A = "c0000000-0000-0000-0000-000000000001";
const CONV_B = "c0000000-0000-0000-0000-000000000002";
const SCOPE_A = { businessId: BUSINESS, venueId: VENUE, venueName: "Cellar Bar North" };
const SCOPE_B = { businessId: BUSINESS, venueId: VENUE_B, venueName: "Tasting Room South" };

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;

/** Lays the thread out as a browser would: the newest turn starts `at.top` below the top of the content, whatever is scrolled. */
function layOut(at: { top: number }) {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const scrolled = container.querySelector('[role="log"]')?.scrollTop ?? 0;
    return { top: this.hasAttribute("data-turn") ? 100 + at.top - scrolled : 100 } as DOMRect;
  });
}

function renderSheet(props: Partial<PilotAssistantSheetProps> = {}) {
  act(() => {
    root.render(
      <PilotAssistantSheet
        scope={SCOPE_A}
        route="/pilot/today"
        selectedEntity={{ kind: "wine", id: "30000000-0000-0000-0000-000000000009", label: "Sample Reserve 2019" }}
        {...props}
      />,
    );
  });
}

async function clickButton(text: string) {
  const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
  const button = buttons.find((btn) => btn.textContent?.trim() === text || btn.getAttribute("aria-label") === text);
  if (!button) throw new Error(`Button not found: ${text}`);
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
}

async function submitQuestion(text: string) {
  const input = container.querySelector<HTMLInputElement>('input[type="text"]');
  expect(input).not.toBeNull();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, text);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await clickButton("Ask");
}

function answerBody(conversationId: string, venueId: string, message: string, opts: {
  grounded?: boolean; trimmed?: boolean; readState?: string; truncated?: boolean; evidenceLabel?: string;
} = {}) {
  const { grounded = true, trimmed = false, readState = "rows", truncated = false, evidenceLabel } = opts;
  return {
    scope: { businessId: BUSINESS, venueId },
    conversation: { id: conversationId, turn: 1 },
    message,
    result: {
      kind: "answer", text: message, grounded, evidenceTrimmed: trimmed, refusals: [], readState,
      reads: readState === "no_read" ? [] : [{ callId: "c1", tool: "stock_summary", read: "rows", truncated }],
      evidence: evidenceLabel ? [{
        callId: "c1", tool: "stock_summary", observed: 1, dropped: 0, trimmed,
        refs: [{ kind: "wine", id: "w1", label: evidenceLabel, asOf: "2026-12-20T10:00:00Z" }],
      }] : [],
    },
  };
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", splitChatList(fetchMock));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("PilotAssistantSheet", () => {
  it("completes stock question -> grounded evidence -> proposal -> Confirm -> Undo flow", async () => {
    const pendingProposal = proposalView({ status: "pending" });
    const confirmedProposal = proposalView({ status: "executed", result: executedResult("receive"), undoEligible: true, canUndo: true });
    const undoneProposal = proposalView({ status: "executed", undoState: "undone", undoEligible: false, canUndo: false });
    const onProposalChanged = vi.fn();

    fetchMock
      .mockResolvedValueOnce(jsonResponse(answerBody(CONV_A, VENUE, "You have 6 bottles of Sample Reserve 2019.", {
        evidenceLabel: "Sample Reserve 2019 · 6 bottles",
      })))
      .mockResolvedValueOnce(jsonResponse({
        scope: { businessId: BUSINESS, venueId: VENUE },
        conversation: { id: CONV_A, turn: 2 },
        message: "Prepared a receipt proposal for 2 bottles of Sample Reserve 2019.",
        result: { kind: "proposal", proposal: pendingProposal, text: "Prepared a receipt proposal for 2 bottles." },
      }))
      .mockResolvedValueOnce(jsonResponse({ scope: { businessId: BUSINESS, venueId: VENUE }, proposal: confirmedProposal }))
      .mockResolvedValueOnce(jsonResponse({ scope: { businessId: BUSINESS, venueId: VENUE }, proposal: undoneProposal }));

    renderSheet({ onProposalChanged });
    expect(container.querySelector('[data-testid="assistant-venue-badge"]')?.textContent).toBe("Cellar Bar North");
    expect(container.querySelector('[data-testid="assistant-context-badge"]')?.textContent).toContain("Today");

    await clickButton("What's in stock here?");
    expect(container.textContent).toContain("You have 6 bottles of Sample Reserve 2019.");
    expect(container.querySelector('[data-read-state="complete"]')).not.toBeNull();
    expect(container.textContent).not.toMatch(/Complete read|Partial list|Couldn’t check/);
    expect(container.querySelector<HTMLDetailsElement>("details")?.open).toBe(false);
    expect(container.querySelector("summary")?.textContent).toBe("Records looked at (1)");
    expect(container.textContent).toContain("Sample Reserve 2019 · 6 bottles");

    const [turn1Url, turn1Init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(turn1Url).toBe(`/api/pilot/agent/turn?businessId=${BUSINESS}&venueId=${VENUE}`);
    const turn1Body = JSON.parse(String(turn1Init.body));
    expect(turn1Body.turn).toBe(1);
    expect(turn1Body.startKey).toBeTypeOf("string");
    expect(turn1Body.conversationId).toBeUndefined();

    await submitQuestion("Receive 2 bottles of Sample Reserve");
    const turn2Body = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body));
    expect(turn2Body.turn).toBe(2);
    expect(turn2Body.conversationId).toBe(CONV_A);
    expect(container.textContent).toContain("Waiting for confirmation");

    await clickButton("Confirm");
    expect(onProposalChanged).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Receipt confirmed");
    expect(fetchMock.mock.calls[2][0]).toBe(`/api/pilot/agent/proposals/confirm?businessId=${BUSINESS}&venueId=${VENUE}`);

    await clickButton("Undo");
    expect(onProposalChanged).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("Undone");
    const [undoUrl, undoInit] = fetchMock.mock.calls[3] as [string, RequestInit];
    expect(undoUrl).toBe(`/api/pilot/agent/proposals/undo?businessId=${BUSINESS}&venueId=${VENUE}`);
    const undoBody = JSON.parse(String(undoInit.body));
    expect(undoBody.proposalId).toBe(pendingProposal.id);
    expect(undoBody.digest).toBe(pendingProposal.digest);
    expect(undoBody.undoKey).toBeTypeOf("string");
    expect(undoBody.reason).toBeTruthy();
  });

  it("opens the newest turn at its question, and keeps the message box focused while it is sending", async () => {
    let answer!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => { answer = resolve; }));
    const at = { top: 300 };
    layOut(at);
    renderSheet();
    const input = container.querySelector<HTMLInputElement>('input[type="text"]')!;
    input.focus();
    await submitQuestion("What's in stock here?");
    expect(input.readOnly).toBe(true);
    expect(document.activeElement).toBe(input);
    expect(container.querySelector('[role="log"]')?.scrollTop).toBe(288);
    at.top = 400;
    await act(async () => answer(jsonResponse(answerBody(CONV_A, VENUE, "6 sealed."))));
    expect(container.querySelector('[role="log"]')?.scrollTop).toBe(388);
    expect(input.readOnly).toBe(false);
    expect(document.activeElement).toBe(input);
  });

  it("scrolls to an answer that arrived while the panel was hidden once the panel is shown", async () => {
    let answer!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => { answer = resolve; }));
    const at = { top: 300 };
    layOut(at);
    renderSheet();
    await submitQuestion("What's in stock here?");
    renderSheet({ visible: false });
    at.top = 400;
    await act(async () => answer(jsonResponse(answerBody(CONV_A, VENUE, "6 sealed."))));
    const thread = container.querySelector('[role="log"]')!;
    expect(thread.scrollTop).toBe(288);
    renderSheet({ visible: true });
    expect(thread.scrollTop).toBe(388);
    thread.scrollTop = 40;
    renderSheet({ visible: false });
    renderSheet({ visible: true });
    expect(thread.scrollTop).toBe(40);
  });

  it("leaves the thread where the person scrolled it while the answer was on its way", async () => {
    let answer!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => { answer = resolve; }));
    layOut({ top: 300 });
    renderSheet();
    await submitQuestion("What's in stock here?");
    const thread = container.querySelector('[role="log"]')!;
    thread.scrollTop = 40;
    await act(async () => answer(jsonResponse(answerBody(CONV_A, VENUE, "6 sealed."))));
    expect(thread.scrollTop).toBe(40);
  });

  it("marks an answer as partial when another lookup failed or was refused", async () => {
    for (const extra of [{ lookupFaults: 1 }, { refusals: [{ callId: "c2", tool: "explain_variance", code: "forbidden" }] }]) {
      const body = answerBody(CONV_A, VENUE, "6 sealed.");
      fetchMock.mockResolvedValueOnce(jsonResponse({ ...body, result: { ...body.result, ...extra } }));
      renderSheet();
      await submitQuestion("What's in stock here?");
      expect(container.querySelector("[data-turn]")?.getAttribute("data-read-state")).toBe("lower_bound");
      act(() => root.render(null));
    }
  });

  it("clears previous venue conversation immediately when scope.venueId switches", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(answerBody(CONV_A, VENUE, "Venue A secret Pinot Noir count is 12.", {
        trimmed: true, truncated: true,
      })))
      .mockResolvedValueOnce(jsonResponse(answerBody(CONV_B, VENUE_B, "Venue B has 3 bottles of Riesling.")));

    renderSheet({ scope: SCOPE_A });
    await clickButton("What's in stock here?");
    expect(container.textContent).toContain("Venue A secret Pinot Noir count is 12.");
    expect(container.querySelector('[data-read-state="lower_bound"]')?.textContent).toContain("Partial list");

    renderSheet({ scope: SCOPE_B });
    expect(container.querySelector('[data-testid="assistant-venue-badge"]')?.textContent).toBe("Tasting Room South");
    expect(container.textContent).not.toContain("Venue A secret Pinot Noir count is 12.");
    expect(container.querySelector('[data-turn]')).toBeNull();

    await clickButton("Why are we short?");
    const [venueBUrl, venueBInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(venueBUrl).toBe(`/api/pilot/agent/turn?businessId=${BUSINESS}&venueId=${VENUE_B}`);
    const venueBBody = JSON.parse(String(venueBInit.body));
    expect(venueBBody.turn).toBe(1);
    expect(venueBBody.startKey).toBeTypeOf("string");
    expect(venueBBody.conversationId).toBeUndefined();
    expect(container.textContent).toContain("Venue B has 3 bottles of Riesling.");
  });

  it("renders an accessible unavailable alert on 503 and retries the exact same turn", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ message: "The assistant is temporarily unavailable." }, 503))
      .mockResolvedValueOnce(jsonResponse(answerBody(CONV_A, VENUE, "Count check ready after retry.", {
        grounded: false, readState: "no_read",
      })));

    renderSheet();
    await clickButton("Which bottles are open?");

    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.getAttribute("data-alert-kind")).toBe("unavailable");
    expect(alert?.textContent).toContain("The assistant is temporarily unavailable.");

    await clickButton("Retry");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain("Count check ready after retry.");
    expect(container.querySelector('[data-read-state="no_read"]')).not.toBeNull();
    expect(container.textContent).not.toContain("Couldn’t check");

    const firstBody = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
    const retryBody = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body));
    expect(retryBody).toEqual(firstBody);
  });

  it("reloads a chat, and New chat starts another without deleting it", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(answerBody(CONV_A, VENUE, "Initial reply.")))
      .mockResolvedValueOnce(jsonResponse({
        scope: { businessId: BUSINESS, venueId: VENUE },
        conversation: { id: CONV_A, lastTurn: 1 },
        turns: [{ turn: 1, status: "answered", personText: "Why are we short?", replyText: "Reloaded server reply.", resultKind: "answer", proposalId: null, proposalStatus: null }],
      }))
      .mockResolvedValueOnce(jsonResponse(answerBody(CONV_B, VENUE, "A fresh reply.")));

    renderSheet();
    await clickButton("Why are we short?");
    expect(container.textContent).toContain("Initial reply.");

    await clickButton("Reload chat");
    expect(fetchMock.mock.calls[1][0]).toBe(`/api/pilot/agent/conversations/${CONV_A}?businessId=${BUSINESS}&venueId=${VENUE}`);
    expect(container.textContent).toContain("Reloaded server reply.");

    await clickButton("New chat");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(container.textContent).not.toContain("Reloaded server reply.");

    await clickButton("Why are we short?");
    const [first, second] = [0, 2].map((index) => JSON.parse(String((fetchMock.mock.calls[index][1] as RequestInit).body)));
    expect(second).toMatchObject({ turn: 1 });
    expect(second.conversationId).toBeUndefined();
    expect(second.startKey).not.toBe(first.startKey);
  });

  it("disables Confirm on a summary-only count proposal until quantities are loaded via GET, while keeping Reject enabled", async () => {
    const summaryCount = countProposalSummary();
    const fullCount = countProposalRead();
    const confirmedCount = countProposalView({ status: "executed", result: countResult(), undoEligible: true, canUndo: true });
    const onProposalChanged = vi.fn();

    fetchMock
      .mockResolvedValueOnce(jsonResponse({
        scope: { businessId: BUSINESS, venueId: VENUE },
        conversation: { id: CONV_A, turn: 1 },
        message: "Prepared an exact count of 2 items.",
        result: { kind: "proposal", proposal: summaryCount, text: "Prepared an exact count of 2 items." },
      }))
      .mockResolvedValueOnce(jsonResponse({ scope: { businessId: BUSINESS, venueId: VENUE }, proposal: fullCount }))
      .mockResolvedValueOnce(jsonResponse({ scope: { businessId: BUSINESS, venueId: VENUE }, proposal: confirmedCount }));

    renderSheet({ onProposalChanged });
    await clickButton("Which bottles are open?");

    const findBtn = (label: string) =>
      Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.trim() === label);
    expect(findBtn("Confirm")?.disabled).toBe(true);
    expect(findBtn("Reject")?.disabled).toBe(false);
    expect(findBtn("Check the amounts")).toBeDefined();

    await clickButton("Check the amounts");
    expect(fetchMock.mock.calls[1][0]).toBe(
      `/api/pilot/agent/proposals?proposalId=${PROPOSAL}&businessId=${BUSINESS}&venueId=${VENUE}`,
    );
    expect((fetchMock.mock.calls[1][1] as RequestInit).method).toBe("GET");
    expect(onProposalChanged).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Sample Reserve");
    expect(container.textContent).toContain(wineLabel(WINE_IDENTITY));
    expect(container.textContent).toContain("Synthetic shelf");
    expect(container.textContent).toContain("Records say 500 ml, you counted 400 ml (100 ml less)");
    expect(container.textContent).toContain("Records say 4 sealed, you counted 3 (1 fewer)");
    expect(findBtn("Confirm")?.disabled).toBe(false);

    await clickButton("Confirm");
    expect(onProposalChanged).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Count confirmed");
    expect(container.textContent).toContain(wineLabel(WINE_IDENTITY));
    expect(fetchMock.mock.calls[2][0]).toBe(`/api/pilot/agent/proposals/confirm?businessId=${BUSINESS}&venueId=${VENUE}`);
  });

  it("reads the vintage and size of a count that was just prepared, and never holds Confirm for them", async () => {
    const answer = { scope: { businessId: BUSINESS, venueId: VENUE }, conversation: { id: CONV_A, turn: 1 }, message: "Prepared.", result: { kind: "proposal", proposal: countProposalView(), text: "Prepared." } };
    let arrive: (response: Response) => void = () => undefined;
    fetchMock.mockResolvedValueOnce(jsonResponse(answer)).mockReturnValueOnce(new Promise<Response>((resolve) => { arrive = resolve; }));
    renderSheet();
    await clickButton("Which bottles are open?");

    const confirm = () => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.trim() === "Confirm");
    expect(fetchMock.mock.calls[1][0]).toBe(`/api/pilot/agent/proposals?proposalId=${PROPOSAL}&businessId=${BUSINESS}&venueId=${VENUE}`);
    expect(container.textContent).not.toContain(wineLabel(WINE_IDENTITY));
    expect(confirm()?.disabled).toBe(false);

    await act(async () => arrive(jsonResponse({ scope: answer.scope, proposal: countProposalRead() })));
    expect(container.textContent).toContain(wineLabel(WINE_IDENTITY));
    expect(confirm()?.disabled).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockResolvedValueOnce(jsonResponse({ scope: answer.scope, proposal: countProposalView({ status: "executed", result: countResult() }) }));
    await clickButton("Confirm");
    expect(container.textContent).toContain("Count confirmed");
    expect(container.textContent).toContain(wineLabel(WINE_IDENTITY));
  });

  it("displays wine, place, expected, and counted quantities immediately when full count details are present", async () => {
    const fullCount = countProposalView();
    fetchMock.mockResolvedValueOnce(jsonResponse({
      scope: { businessId: BUSINESS, venueId: VENUE },
      conversation: { id: CONV_A, turn: 1 },
      message: "Prepared an exact count of 2 items.",
      result: { kind: "proposal", proposal: fullCount, text: "Prepared an exact count of 2 items." },
    }));

    renderSheet();
    await clickButton("Which bottles are open?");

    expect(container.textContent).toContain("Sample Reserve");
    // Without the vintage and size on record here, the card doesn't guess at them.
    expect(container.textContent).not.toContain("vintage unknown");
    expect(container.textContent).toContain("Synthetic shelf");
    expect(container.textContent).toContain("Records say 500 ml, you counted 400 ml (100 ml less)");
    const confirmBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.trim() === "Confirm");
    expect(confirmBtn?.disabled).toBe(false);
  });
});
