import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
const QUESTION = "What is in stock?";
const PENDING = { status: "pending", replyText: null, resultKind: null } as const;
const PREPARED = { replyText: "Here’s a delivery to check.", resultKind: "proposal", proposalId: PROPOSAL, proposalStatus: "pending" } as const;

let container: HTMLDivElement;
let root: Root;
let server: ReturnType<typeof chatServer>;
let changed: ReturnType<typeof vi.fn<() => void>>;
let unsubscribe: () => void;

const button = (name: string) => Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
  .find((item) => item.getAttribute("aria-label") === name || item.textContent?.trim() === name);
const input = () => container.querySelector<HTMLInputElement>('input[type="text"]')!;
const row = (id: string) => container.querySelector(`[data-chat="${id}"]`);
const turns = () => container.querySelectorAll("[data-turn]");
const asked = () => server.sent("POST", TURN).map((item) => item.body!);
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function press(target: HTMLButtonElement | null | undefined, name = "button") {
  if (!target) throw new Error(`Not found: ${name}`);
  await act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); });
  await settle();
}
const click = (name: string) => press(button(name), name);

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
  await settle();
}

/** The server stores the turn as `end`, and its answer never arrives: it hangs, or fails when `status` is given. */
function loseAnswer(end: Partial<ReloadedTurn>, status?: number, id = CHAT) {
  server.turn.mockImplementationOnce((body) => {
    const turn = body.turn as number, before = server.held.get((body.conversationId as string | undefined) ?? id);
    const chat = before?.chat ?? { ...pastChat(id, String(body.message)), startKey: String(body.startKey) };
    server.held.set(chat.id, { chat: { ...chat, lastTurn: turn },
      turns: [...(before?.turns ?? []), storedTurn(turn, { personText: String(body.message), ...end })] });
    return status ? jsonResponse({ message: "Not available." }, status) : new Promise<Response>(() => {});
  });
}
const answers = (text = "Answered.") => server.turn.mockImplementation((body) =>
  jsonResponse(answerJson((body.conversationId as string) ?? CHAT, body.turn as number, text)));

function holdForget() {
  let finish!: (refused?: Response) => Promise<void>;
  server.forget.mockImplementationOnce(() => new Promise((resolve) => {
    finish = async (refused) => { await act(async () => resolve(refused)); await settle(); };
  }));
  return (refused?: Response) => finish(refused);
}
async function startForgetting(question: string) {
  await click("Past chats");
  await click(`Forget: ${question}`);
  await click("Forget chat");
}

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  server = chatServer();
  answers();
  changed = vi.fn<() => void>();
  unsubscribe = onProposalChanged(changed);
  vi.stubGlobal("fetch", server.fetch);
});

afterEach(() => {
  unsubscribe();
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a slow Forget", () => {
  beforeEach(async () => {
    server.held.set(CHAT, { chat: pastChat(CHAT, QUESTION), turns: [storedTurn(1)] });
    server.held.set(OTHER, { chat: pastChat(OTHER, "Which bottles are open?"), turns: [storedTurn(1)] });
    await render();
    await click("Past chats");
    await press(row(CHAT)?.querySelector("button"));
  });

  it("keeps the chat from being asked, read again or replaced after the list is closed, and then empties it", async () => {
    const finish = holdForget();
    await startForgetting(QUESTION);
    await click("Back to chat");
    expect(container.textContent).toContain("Forgetting that chat…");
    for (const name of ["Reload chat", "New chat", "Open bottles"]) expect(button(name)?.disabled, name).toBe(true);
    expect(input().readOnly).toBe(true);
    await finish();
    expect(turns()).toHaveLength(0);
    expect(container.textContent).not.toContain("Forgetting");
    await ask("Which bottles are open?");
    expect(asked()[0]).not.toHaveProperty("conversationId");
    expect(asked()[0]).toMatchObject({ turn: 1 });
  });

  it("still holds every row when the list is opened again", async () => {
    const finish = holdForget();
    await startForgetting(QUESTION);
    await click("Back to chat");
    await click("Past chats");
    expect(row(OTHER)?.querySelector("button")?.disabled).toBe(true);
    expect(row(CHAT)?.textContent).toContain("Forgetting…");
    expect(container.textContent).not.toContain("once the current one is ready");
    await finish();
    expect(row(CHAT)).toBeNull();
    expect(row(OTHER)?.querySelector("button")?.disabled).toBe(false);
  });

  it("says so beside the chat when it failed after the list was closed", async () => {
    const finish = holdForget();
    await startForgetting(QUESTION);
    await click("Back to chat");
    await finish(jsonResponse({ message: "Try again soon." }, 503));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("That chat wasn’t forgotten. Try again soon.");
    expect(turns()).toHaveLength(1);
    await ask("And now?");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("lets go when the person changes, without a word about the other person's chat", async () => {
    holdForget();
    await startForgetting(QUESTION);
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    expect(container.textContent).not.toContain("Forgetting");
    await ask("Which bottles are open?");
    expect(asked()).toHaveLength(1);
  });

  it("does not bring the row back from a list read that began before", async () => {
    const before = [...server.held.values()].map((entry) => entry.chat);
    let list!: (response: Response) => void;
    server.list.mockImplementationOnce(() => new Promise((resolve) => { list = resolve; }));
    await startForgetting(QUESTION);
    expect(row(CHAT)).toBeNull();
    await act(async () => list(jsonResponse({ scope: scopeOf(), conversations: before })));
    await settle();
    expect(row(CHAT)).toBeNull();
    expect(row(OTHER)).not.toBeNull();
  });
});

it("forgetting the chat of a question that failed takes its Retry and its text away too", async () => {
  await render();
  loseAnswer({}, 503);
  await ask(QUESTION);
  expect(button("Retry")).toBeDefined();
  await startForgetting(QUESTION);
  await click("Back to chat");
  expect(button("Retry")).toBeUndefined();
  expect(input().value).toBe("");
  await ask("Which bottles are open?");
  expect(asked()[1].startKey).not.toBe(asked()[0].startKey);
});

describe("a question whose answer was lost", () => {
  it("leaves the message box when its chat is opened and holds the answer", async () => {
    await render();
    loseAnswer({ replyText: "6 sealed." }, 503);
    await ask(QUESTION);
    expect(input().value).toBe(QUESTION);
    await click("Past chats");
    await press(row(CHAT)?.querySelector("button"));
    expect(container.textContent).toContain("6 sealed.");
    expect(input().value).toBe("");
  });

  it("stays in the box when the chat holds it as failed", async () => {
    await render();
    loseAnswer({ status: "failed", resultKind: "failed" }, 503);
    await ask(QUESTION);
    await click("Past chats");
    await press(row(CHAT)?.querySelector("button"));
    expect(input().value).toBe(QUESTION);
  });

  it("opens the chat the server already holds when it refuses a changed question, and New chat is a way out", async () => {
    await render();
    loseAnswer({ replyText: "6 sealed." }, 503);
    await ask(QUESTION);
    server.turn.mockImplementation(() => jsonResponse({ code: "changed", message: "Already sent with a different message." }, 409));
    await ask("Which bottles are open?");
    expect(button("New chat")?.disabled).toBe(false);
    expect(button("Retry")).toBeUndefined();
    await click("Open that chat");
    expect(container.textContent).toContain("6 sealed.");
    expect(input().value).toBe("Which bottles are open?");
    answers();
    await click("Ask");
    expect(asked().at(-1)).toMatchObject({ conversationId: CHAT, turn: 2 });
  });

  it("says plainly when that chat can't be looked for, and New chat still works", async () => {
    await render();
    server.turn.mockImplementation(() => jsonResponse({ code: "changed", message: "Changed." }, 409));
    server.list.mockImplementation(() => jsonResponse({ message: "Not found." }, 404));
    await ask(QUESTION);
    await click("Open that chat");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("We couldn’t look for that chat.");
    await click("New chat");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    answers();
    await click("Ask");
    expect(asked()[1].startKey).not.toBe(asked()[0].startKey);
  });
});

describe("a stopped question that couldn't be checked", () => {
  beforeEach(async () => {
    await render();
    loseAnswer({ replyText: "6 sealed." });
    server.list.mockImplementation(() => jsonResponse({ message: "Down." }, 503));
    await ask(QUESTION);
    await click("Stop");
    await settle(4000);
    expect(input().value).toBe(QUESTION);
  });

  it("keeps its start key, so asking it again finds the first one", async () => {
    await click("Ask");
    expect(asked()[1]).toEqual(asked()[0]);
  });

  it("can be checked again, and then shows the answer once", async () => {
    server.list.mockImplementation(() => jsonResponse({ scope: scopeOf(), conversations: [...server.held.values()].map((entry) => entry.chat) }));
    await click("Check again");
    expect(container.textContent).toContain("6 sealed.");
    expect(turns()).toHaveLength(1);
    expect(input().value).toBe("");
    expect(container.textContent).not.toContain("couldn’t check");
  });
});

it("says when another question took the stopped one's place, and gives the stopped one back", async () => {
  server.held.set(CHAT, { chat: pastChat(CHAT, QUESTION), turns: [storedTurn(1)] });
  await render();
  await click("Past chats");
  await press(row(CHAT)?.querySelector("button"));
  loseAnswer({ personText: "How much Riesling is left?" });
  await ask("Which bottles are open?");
  await click("Stop");
  await settle(4000);
  expect(container.textContent).toContain("How much Riesling is left?");
  expect(container.textContent).toContain("yours wasn’t asked");
  expect(input().value).toBe("Which bottles are open?");
});

describe("a stopped question that is still being finished", () => {
  beforeEach(async () => {
    server.proposal.mockImplementation(() => jsonResponse({ scope: scopeOf(), proposal: proposalView({ id: PROPOSAL, status: "pending" }) }));
    await render();
    loseAnswer(PENDING);
    await ask("Receive six bottles.");
    await click("Stop");
    await settle(4000);
    expect(changed).not.toHaveBeenCalled();
  });
  const finishFirst = () => { server.held.get(CHAT)!.turns[0] = storedTurn(1, { personText: "Receive six bottles.", ...PREPARED }); };

  it("shows what it prepared on Reload, ready to confirm, and tells the page once", async () => {
    finishFirst();
    await click("Reload");
    expect(button("Confirm")?.disabled).toBe(false);
    expect(container.textContent).not.toContain("still being finished");
    expect(changed).toHaveBeenCalledTimes(1);
    await click("Reload chat");
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("is looked at again after the next answer, which stays as it is", async () => {
    server.turn.mockImplementation((body) => { finishFirst(); return jsonResponse(answerJson(CHAT, body.turn as number, "Three are open.")); });
    await ask("Which bottles are open?");
    expect(turns()).toHaveLength(2);
    expect(button("Confirm")?.disabled).toBe(false);
    expect(container.textContent).toContain("Three are open.");
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("keeps saying so while it isn't finished, whatever is asked next", async () => {
    answers("Three are open.");
    await ask("Which bottles are open?");
    expect(container.textContent).toContain("An earlier question is still being finished.");
    expect(changed).not.toHaveBeenCalled();
  });
});
