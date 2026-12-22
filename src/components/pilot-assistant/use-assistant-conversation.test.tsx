import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSINESS, VENUE } from "@/domains/agents/proposal-view.test-helper";
import { useAssistantConversation } from "./use-assistant-conversation";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const CONV_A = "c0000000-0000-0000-0000-000000000001";
const CONV_B = "c0000000-0000-0000-0000-000000000002";
const SCOPE = { businessId: BUSINESS, venueId: VENUE, venueName: "Cellar Bar North" };

type HookReturn = ReturnType<typeof useAssistantConversation>;

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function answerPayload(conversationId: string, message: string) {
  return {
    scope: { businessId: BUSINESS, venueId: VENUE },
    conversation: { id: conversationId, turn: 1 },
    message,
    result: { kind: "answer", text: message, grounded: true, evidenceTrimmed: false, refusals: [], readState: "rows", reads: [], evidence: [] },
  };
}

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;
let latest: HookReturn;

function Harness({ onState }: { onState: (state: HookReturn) => void }) {
  const state = useAssistantConversation({ scope: SCOPE, route: "/pilot/today", selectedEntity: null });
  useLayoutEffect(() => {
    onState(state);
  });
  return <div data-count={state.entries.length}>{state.entries.map((e) => e.replyText).join("|")}</div>;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("useAssistantConversation session change isolation", () => {
  it("clears transcript, draft, and conversation id immediately on terroir:session-changed", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(answerPayload(CONV_A, "Actor A private stock reply.")))
      .mockResolvedValueOnce(jsonResponse(answerPayload(CONV_B, "Actor B fresh stock reply.")));

    act(() => root.render(<Harness onState={(state) => { latest = state; }} />));
    await act(async () => {
      latest.sendText("What is in stock?");
      await Promise.resolve();
    });
    expect(latest.conversationId).toBe(CONV_A);
    expect(latest.entries).toHaveLength(1);
    expect(container.textContent).toContain("Actor A private stock reply.");

    act(() => latest.setDraft("Unsent Actor A draft"));
    expect(latest.draft).toBe("Unsent Actor A draft");

    act(() => {
      window.dispatchEvent(new Event("terroir:session-changed"));
    });

    expect(latest.conversationId).toBeNull();
    expect(latest.entries).toHaveLength(0);
    expect(latest.draft).toBe("");
    expect(container.textContent).not.toContain("Actor A private stock reply.");

    await act(async () => {
      latest.sendText("Fresh question for Actor B");
      await Promise.resolve();
    });

    const firstBody = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
    const secondBody = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body));
    expect(secondBody.turn).toBe(1);
    expect(secondBody.conversationId).toBeUndefined();
    expect(secondBody.startKey).toBeTypeOf("string");
    expect(secondBody.startKey).not.toBe(firstBody.startKey);
    expect(container.textContent).toContain("Actor B fresh stock reply.");
  });

  it("sends one question once when it is submitted twice in the same moment, and can send the next", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(answerPayload(CONV_A, "6 sealed.")));
    act(() => root.render(<Harness onState={(state) => { latest = state; }} />));
    await act(async () => { latest.sendText("What is in stock?"); latest.sendText("What is in stock?"); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(latest.entries).toHaveLength(1);
    await act(async () => { latest.sendText("Which bottles are open?"); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("aborts in-flight requests and ignores late responses on terroir:session-changed", async () => {
    let capturedSignal: AbortSignal | undefined;
    let resolveFetch!: (response: Response) => void;
    fetchMock.mockImplementationOnce((_url: string, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      });
    });

    act(() => root.render(<Harness onState={(state) => { latest = state; }} />));
    act(() => latest.sendText("In-flight question from Actor A"));
    expect(latest.busy).toBe(true);
    expect(capturedSignal?.aborted).toBe(false);

    act(() => {
      window.dispatchEvent(new Event("terroir:session-changed"));
    });

    expect(capturedSignal?.aborted).toBe(true);
    expect(latest.busy).toBe(false);
    expect(latest.entries).toHaveLength(0);

    await act(async () => {
      resolveFetch(jsonResponse(answerPayload(CONV_A, "Late Actor A leak")));
      await Promise.resolve();
    });

    expect(latest.entries).toHaveLength(0);
    expect(latest.conversationId).toBeNull();
    expect(container.textContent).not.toContain("Late Actor A leak");
  });
});
