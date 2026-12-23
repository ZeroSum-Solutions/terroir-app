import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STALE_PENDING_MS } from "@/domains/agents/conversation/conversation-state";
import { PROPOSAL, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { onProposalChanged } from "@/lib/pilot/assistant-events";
import type { ReloadedTurn } from "./assistant-api";
import { answerJson, chatServer, jsonResponse, pastChat, scopeOf, storedTurn } from "./chat-fetch.test-helper";
import { PilotAssistantSheet } from "./pilot-assistant-sheet";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const CHAT = "c0000000-0000-0000-0000-000000000001";
const OTHER = "c0000000-0000-0000-0000-000000000002";
const SCOPE = { ...scopeOf(), venueName: "Cellar Bar North" };
const TURN = "/api/pilot/agent/turn";
const RECEIVE = "Receive six bottles.";
const OPEN = "Which bottles are open?";
const PENDING = { status: "pending", replyText: null, resultKind: null } as const;
const PREPARED = { replyText: "Here’s a delivery to check.", resultKind: "proposal", proposalId: PROPOSAL, proposalStatus: "pending" } as const;
const never = () => new Promise<Response>(() => {});

let container: HTMLDivElement;
let root: Root;
let server: ReturnType<typeof chatServer>;
let changed: ReturnType<typeof vi.fn<() => void>>;
let unsubscribe: () => void;

const button = (name: string) => Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
  .find((item) => item.getAttribute("aria-label") === name || item.textContent?.trim() === name);
const input = () => container.querySelector<HTMLInputElement>('input[placeholder^="Ask about"]')!;
const turns = () => container.querySelectorAll("[data-turn]");
const asked = () => server.sent("POST", TURN).map((item) => item.body!);
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function press(target: HTMLButtonElement | null | undefined, name = "button") {
  if (!target) throw new Error(`Not found: ${name}`);
  await act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); });
  await settle();
}
const click = (name: string) => press(button(name), name);
async function openPastChat(id: string) {
  await click("Past chats");
  await press(container.querySelector<HTMLButtonElement>(`[data-chat="${id}"] button`), id);
}

async function type(text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input(), text);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function ask(text: string) {
  await type(text);
  await click("Ask");
}

/** The server stores the turn as `end`, and its answer never arrives: it hangs, or fails when `status` is given. */
function loseAnswer(end: Partial<ReloadedTurn>, status?: number) {
  server.turn.mockImplementationOnce((body) => {
    const turn = body.turn as number, before = server.held.get((body.conversationId as string | undefined) ?? CHAT);
    const chat = before?.chat ?? { ...pastChat(CHAT, String(body.message)), startKey: String(body.startKey) };
    server.held.set(chat.id, { chat: { ...chat, lastTurn: turn },
      turns: [...(before?.turns ?? []), storedTurn(turn, { personText: String(body.message), ...end })] });
    return status ? jsonResponse({ message: "Not available." }, status) : never();
  });
}
const refuse = (code: string) => server.turn.mockImplementation(() => jsonResponse({ code, message: `Refused: ${code}.` }, 409));
const answers = (text = "Answered.") => server.turn.mockImplementation((body) =>
  jsonResponse(answerJson((body.conversationId as string) ?? CHAT, body.turn as number, text)));
const finish = (turn: number, end: Partial<ReloadedTurn>) => {
  const { turns: stored } = server.held.get(CHAT)!;
  stored[turn - 1] = storedTurn(turn, { personText: stored[turn - 1].personText, ...end });
};
const noList = () => server.list.mockImplementation(() => jsonResponse({ message: "Down." }, 503));

beforeEach(async () => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  server = chatServer();
  server.proposal.mockImplementation(() => jsonResponse({ scope: scopeOf(), proposal: proposalView({ id: PROPOSAL, status: "pending" }) }));
  answers();
  changed = vi.fn<() => void>();
  unsubscribe = onProposalChanged(changed);
  vi.stubGlobal("fetch", server.fetch);
  await act(async () => root.render(<PilotAssistantSheet scope={SCOPE} route="/pilot/today" />));
  await settle();
});

afterEach(() => {
  unsubscribe();
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a question the server is still answering", () => {
  beforeEach(async () => {
    loseAnswer(PENDING, 503);
    await ask(RECEIVE);
    refuse("in_progress");
    await click("Retry");
  });

  it("keeps its Retry, which sends the very same request", async () => {
    expect(button("Open that chat")).toBeUndefined();
    await click("Retry");
    expect(asked()).toHaveLength(3);
    expect(asked()[2]).toEqual(asked()[0]);
  });

  it("can be sent again from its open chat once it is overdue, and then shows what it prepared in its place", async () => {
    await openPastChat(CHAT);
    expect(input().value).toBe("");
    expect(button("Send again")).toBeUndefined();
    await settle(STALE_PENDING_MS + 10_000);
    server.turn.mockImplementation((body) => {
      finish(1, PREPARED);
      return jsonResponse({ scope: scopeOf(), conversation: { id: CHAT, turn: body.turn }, message: PREPARED.replyText,
        result: { kind: "proposal", text: PREPARED.replyText, proposal: proposalView({ id: PROPOSAL, status: "pending" }) } });
    });
    await click("Send again");
    expect(asked().at(-1)).toMatchObject({ turn: 1, message: RECEIVE, screen: asked()[0].screen });
    expect(turns()).toHaveLength(1);
    expect(button("Confirm")?.disabled).toBe(false);
    expect(container.textContent).not.toContain("Send it again");
    expect(changed).toHaveBeenCalledTimes(1);
    answers("Three are open.");
    await ask(OPEN);
    expect(asked().at(-1)).toMatchObject({ conversationId: CHAT, turn: 2 });
  });

  it("keeps the number of the next question when an earlier one is sent again", async () => {
    await openPastChat(CHAT);
    answers("Three are open.");
    await ask(OPEN);
    await settle(STALE_PENDING_MS + 10_000);
    await click("Send again");
    expect(asked().at(-1)).toMatchObject({ turn: 1, message: RECEIVE });
    await ask("Why are we short?");
    expect(asked().at(-1)).toMatchObject({ turn: 3 });
  });

  it("stays out of the message box when sending it again fails", async () => {
    await openPastChat(CHAT);
    await settle(STALE_PENDING_MS + 10_000);
    await click("Send again");
    expect(input().value).toBe("");
    expect(button("Retry")).toBeDefined();
    expect(turns()).toHaveLength(1);
  });
});

describe("leaving a chat whose question couldn't be checked", () => {
  beforeEach(async () => {
    server.held.set(OTHER, { chat: pastChat(OTHER, "What is in stock?"), turns: [storedTurn(1)] });
    await click("Past chats");
    await click("Back to chat");
    loseAnswer(PREPARED);
    noList();
    await ask(RECEIVE);
    await click("Stop");
    await settle(4000);
    expect(input().value).toBe(RECEIVE);
  });

  it("New chat takes the question out of the box and says where to look", async () => {
    await click("New chat");
    expect(input().value).toBe("");
    expect(container.textContent).toContain("Look in Past chats before you ask it again.");
  });

  it("New chat leaves other text in the box alone", async () => {
    await type(OPEN);
    await click("New chat");
    expect(input().value).toBe(OPEN);
    expect(container.textContent).toContain("Look in Past chats before you ask it again.");
  });

  it("opening another chat does the same", async () => {
    server.list.mockImplementation(() => jsonResponse({ scope: scopeOf(), conversations: [...server.held.values()].map((entry) => entry.chat) }));
    await openPastChat(OTHER);
    expect(container.textContent).toContain("Reply 1.");
    expect(input().value).toBe("");
    expect(container.textContent).toContain("Look in Past chats before you ask it again.");
  });
});

it("New chat keeps a question in the box that was looked for and not found", async () => {
  server.turn.mockImplementation(never);
  server.list.mockImplementationOnce(() => jsonResponse({ message: "Down." }, 503));
  await ask(RECEIVE);
  await click("Stop");
  await settle(4000);
  await click("Check again");
  await settle(4000);
  expect(container.textContent).toContain("We didn’t find your question on the server.");
  await click("New chat");
  expect(input().value).toBe(RECEIVE);
});

it("takes the first lost question out of the box although another was tried since", async () => {
  loseAnswer(PREPARED, 503);
  await ask(RECEIVE);
  refuse("changed");
  await click(OPEN);
  expect(input().value).toBe(RECEIVE);
  await click("Open that chat");
  expect(container.textContent).toContain(PREPARED.replyText);
  expect(input().value).toBe("");
});

it("a slow look at earlier turns doesn't make a newer stopped one forgotten", async () => {
  loseAnswer(PENDING);
  await ask(RECEIVE);
  await click("Stop");
  await settle(4000);
  // Turn 2 is answered; the look back that follows is slow and still holds what was true then.
  const real = server.fetch;
  let release!: () => void;
  const before = [...server.held.get(CHAT)!.turns, storedTurn(2, { personText: OPEN })];
  let held = false;
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (held || !url.includes(`/conversations/${CHAT}`)) return real(url, init);
    held = true;
    return new Promise<Response>((resolve) => { release = () => resolve(jsonResponse(
      { scope: scopeOf(), conversation: { id: CHAT, lastTurn: 2 }, turns: before })); });
  });
  server.turn.mockImplementationOnce((body) => {
    server.held.get(CHAT)!.turns = before.slice();
    return jsonResponse(answerJson(CHAT, body.turn as number, "Three are open."));
  });
  await ask(OPEN);
  loseAnswer(PENDING);
  await ask("Receive a case.");
  await click("Stop");
  await settle(4000);
  await act(async () => release());
  await settle();
  finish(3, PREPARED);
  await click("Reload chat");
  expect(button("Confirm")?.disabled).toBe(false);
  expect(changed).toHaveBeenCalledTimes(1);
});

describe("the first answer, found by asking again", () => {
  const replay = () => server.turn.mockImplementation((body) => jsonResponse({ scope: scopeOf(), conversation: { id: CHAT, turn: body.turn },
    replay: true, turn: storedTurn(1, { personText: RECEIVE, ...PREPARED }), message: PREPARED.replyText }));

  beforeEach(async () => {
    loseAnswer(PREPARED);
    noList();
    await ask(RECEIVE);
    await click("Stop");
    await settle(4000);
    replay();
  });

  it("shows the proposal ready to confirm and tells the page once", async () => {
    await click("Ask");
    expect(button("Confirm")?.disabled).toBe(false);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("still shows the answer when the proposal never loads", async () => {
    server.proposal.mockImplementation(never);
    await click("Ask");
    await settle(16_000);
    expect(container.textContent).toContain("The details are on Today.");
    expect(input().readOnly).toBe(false);
    expect(changed).toHaveBeenCalledTimes(1);
  });
});

describe("a connection that hangs", () => {
  it("lets go after Stop and offers to check again", async () => {
    server.list.mockImplementation(never);
    loseAnswer(PREPARED);
    await ask(RECEIVE);
    await click("Stop");
    await settle(16_000);
    expect(container.textContent).toContain("couldn’t check how it ended");
    expect(button("Check again")?.disabled).toBe(false);
    expect(input().readOnly).toBe(false);
  });

  it("says a chat wasn't confirmed as forgotten, and lets go", async () => {
    server.held.set(OTHER, { chat: pastChat(OTHER, "What is in stock?"), turns: [storedTurn(1)] });
    await openPastChat(OTHER);
    vi.stubGlobal("fetch", (_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)); }));
    await click("Past chats");
    await click("Forget: What is in stock?");
    await click("Forget chat");
    await click("Back to chat");
    await settle(31_000);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("We couldn’t confirm that chat was forgotten.");
    expect(input().readOnly).toBe(false);
  });
});

it("treats a chat as forgotten when only the reply was lost, so Retry can't bring it back", async () => {
  loseAnswer({}, 503);
  await ask(RECEIVE);
  server.forget.mockImplementationOnce(() => { server.held.delete(CHAT); return jsonResponse({ message: "Down." }, 503); });
  await click("Past chats");
  await click(`Forget: ${RECEIVE}`);
  await click("Forget chat");
  await click("Back to chat");
  expect(container.textContent).not.toContain("wasn’t forgotten");
  expect(button("Retry")).toBeUndefined();
  expect(input().value).toBe("");
});

describe("the link to Today beside a question the server hasn't finished", () => {
  const link = () => [...container.querySelectorAll("a")].find((item) => item.textContent === "Open it on Today");
  beforeEach(async () => {
    server.held.set(CHAT, { chat: pastChat(CHAT, RECEIVE), turns: [storedTurn(1, PREPARED)] });
    // The proposal can't be read, so the chat shows a note and its link instead of the card.
    server.proposal.mockImplementation(() => jsonResponse({ message: "Unavailable." }, 503));
    await openPastChat(CHAT);
    expect(link()).toBeDefined();
    loseAnswer(PENDING);
    await ask(OPEN);
    await click("Stop");
    await settle(6_000);
  });

  it("waits, also once the question is overdue and can be sent again", async () => {
    expect(link()).toBeUndefined();
    await settle(STALE_PENDING_MS + 10_000);
    expect(button("Send again")).toBeDefined();
    expect(link()).toBeUndefined();
    await click("Send again");
    expect(link()).toBeDefined();
  });

  it("comes back when a look after the next answer shows the question was answered", async () => {
    finish(2, {});
    await ask("What's in stock here?");
    expect(container.textContent).toContain("Reply 2.");
    expect(link()).toBeDefined();
  });
});
