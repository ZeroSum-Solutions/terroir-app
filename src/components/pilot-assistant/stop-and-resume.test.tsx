import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TURN_STOPPED_TEXT } from "@/domains/agents/conversation/conversation-state";
import { PROPOSAL, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { onProposalChanged } from "@/lib/pilot/assistant-events";
import { answerJson, chatServer, jsonResponse, pastChat, scopeOf, storedTurn } from "./chat-fetch.test-helper";
import { PilotAssistantSheet } from "./pilot-assistant-sheet";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const CHAT = "c0000000-0000-0000-0000-000000000001";
const SCOPE = { ...scopeOf(), venueName: "Cellar Bar North" };
const TURN = "/api/pilot/agent/turn";

let container: HTMLDivElement;
let root: Root;
let server: ReturnType<typeof chatServer>;

const buttons = () => Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
const button = (name: string) => buttons().find((item) => item.getAttribute("aria-label") === name || item.textContent?.trim() === name);
const input = () => container.querySelector<HTMLInputElement>('input[type="text"]')!;
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function click(name: string, detail = 1) {
  const target = button(name);
  if (!target) throw new Error(`Button not found: ${name}`);
  await act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail })); });
}

async function ask(text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input(), text);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Ask");
}

async function render() {
  await act(async () => root.render(<PilotAssistantSheet scope={SCOPE} route="/pilot/today" />));
}

/** The server admits the asked turn, then never answers; `end` says how it stored the turn once it notices the Stop. */
function neverAnswer(end: Parameters<typeof storedTurn>[1]) {
  server.turn.mockImplementation((body) => {
    const id = (body.conversationId as string | undefined) ?? CHAT, turn = body.turn as number;
    const before = server.held.get(id);
    const chat = before?.chat ?? { ...pastChat(id, String(body.message)), startKey: String(body.startKey) };
    server.held.set(id, { chat: { ...chat, lastTurn: turn },
      turns: [...(before?.turns ?? []), storedTurn(turn, { personText: String(body.message), ...end })] });
    return new Promise<Response>(() => {});
  });
}

beforeEach(async () => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  server = chatServer();
  vi.stubGlobal("fetch", server.fetch);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a question on its way", () => {
  it("is shown at once with a polite status, and gives way to the answer", async () => {
    let answer!: (response: Response) => void;
    server.turn.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    await render();
    await ask("What is in stock?");
    expect(container.querySelector("[data-turn]")?.textContent).toContain("What is in stock?");
    expect(container.querySelector('[data-pending] [role="status"]')?.textContent).toBe("Looking that up…");
    expect(input().value).toBe("");
    await act(async () => answer(jsonResponse(answerJson(CHAT, 1, "6 sealed."))));
    expect(container.querySelector("[data-pending]")).toBeNull();
    expect(container.querySelectorAll("[data-turn]")).toHaveLength(1);
    expect(container.textContent).toContain("6 sealed.");
  });

  it("goes back in the message box when it couldn't be answered", async () => {
    await render();
    await ask("What is in stock?");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("No answer scripted.");
    expect(container.querySelector("[data-pending]")).toBeNull();
    expect(input().value).toBe("What is in stock?");
  });
});

describe("Stop", () => {
  it("aborts the question, shows how the server ended it, and the next one gets the next number", async () => {
    neverAnswer({ status: "failed", replyText: TURN_STOPPED_TEXT, resultKind: "failed" });
    await render();
    await ask("What is in stock?");
    await click("Stop");
    expect(server.sent("POST", TURN)[0].signal?.aborted).toBe(true);
    await settle();
    expect(container.textContent).toContain(TURN_STOPPED_TEXT);
    expect(container.textContent).not.toContain("Couldn’t check");
    expect(button("Ask")).toBeDefined();

    server.turn.mockImplementation((body) => jsonResponse(answerJson(CHAT, body.turn as number, "Three are open.")));
    await ask("Which bottles are open?");
    expect(server.sent("POST", TURN)[1].body).toMatchObject({ conversationId: CHAT, turn: 2, message: "Which bottles are open?" });
    expect(container.textContent).toContain("Three are open.");
  });

  it("puts a question the server never got back in the box, and asks the next one in a chat of its own", async () => {
    server.turn.mockImplementation(() => new Promise(() => {}));
    await render();
    await ask("What is in stock?");
    await click("Stop");
    expect(container.querySelector('[data-pending] [role="status"]')?.textContent).toBe("Stopping…");
    await settle(4000);
    expect(container.textContent).toContain("Stopped. We didn’t find your question on the server.");
    expect(input().value).toBe("What is in stock?");
    await ask("Which bottles are open?");
    const [first, second] = server.sent("POST", TURN).map((item) => item.body!);
    expect(second).toMatchObject({ turn: 1 });
    expect(second.startKey).not.toBe(first.startKey);
  });

  it("says a turn is still finishing, and Reload shows how it ended", async () => {
    neverAnswer({ status: "pending", replyText: null, resultKind: null });
    await render();
    await ask("What is in stock?");
    await click("Stop");
    await settle(4000);
    expect(container.textContent).toContain("Your last question is still being finished.");
    server.held.get(CHAT)!.turns = [storedTurn(1, { replyText: "6 sealed." })];
    await click("Reload");
    expect(container.textContent).toContain("6 sealed.");
    expect(container.textContent).not.toContain("still being finished");
  });

  it("shows a proposal whose write had already begun, ready to check, and tells the page", async () => {
    const changed = vi.fn();
    const unsubscribe = onProposalChanged(changed);
    neverAnswer({ replyText: "Here’s a delivery to check.", resultKind: "proposal", proposalId: PROPOSAL, proposalStatus: "pending" });
    server.proposal.mockImplementation(() => jsonResponse({ scope: scopeOf(), proposal: proposalView({ id: PROPOSAL, status: "pending" }) }));
    await render();
    await ask("Receive six bottles.");
    await click("Stop");
    await settle();
    unsubscribe();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(button("Confirm")?.disabled).toBe(false);
    expect(container.textContent).toContain("Waiting for confirmation");
  });

  it("offers Retry when an open chat can't be checked, and asks the person to look first when there is no chat yet", async () => {
    await render();
    server.list.mockImplementation(() => jsonResponse({ message: "Down." }, 503));
    server.turn.mockImplementation(() => new Promise(() => {}));
    await ask("What is in stock?");
    await click("Stop");
    await settle(4000);
    expect(container.textContent).toContain("couldn’t check how it ended");

    server.turn.mockImplementation(() => jsonResponse(answerJson(CHAT, 1, "6 sealed.")));
    await ask("What is in stock?");
    server.turn.mockImplementation(() => new Promise(() => {}));
    await ask("Which bottles are open?");
    await click("Stop");
    await settle(4000);
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    server.held.set(CHAT, { chat: pastChat(CHAT, "What is in stock?", 2), turns: [storedTurn(1), storedTurn(2, { replyText: "Three are open." })] });
    await click("Retry");
    expect(container.textContent).toContain("Three are open.");
  });

  it("is not pressed by the second half of a double click on Ask", async () => {
    server.turn.mockImplementation(() => new Promise(() => {}));
    await render();
    await ask("What is in stock?");
    await click("Stop", 2);
    expect(server.sent("POST", TURN)[0].signal?.aborted).toBe(false);
    expect(server.sent("POST", TURN)).toHaveLength(1);
    await click("Stop", 0);
    expect(document.activeElement).toBe(input());
  });
});
