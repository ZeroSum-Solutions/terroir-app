import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ADMISSION_REFUSALS, STALE_PENDING_MS, decideAdmission, type StoredTurnState } from "@/domains/agents/conversation/conversation-state";
import type { AssistantEntityContext } from "./assistant-api";
import { answerJson, chatServer, jsonResponse, pastChat, scopeOf, storedTurn } from "./chat-fetch.test-helper";
import { PilotAssistantSheet } from "./pilot-assistant-sheet";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const CHAT = "c0000000-0000-0000-0000-000000000001";
const SCOPE = { ...scopeOf(), venueName: "Cellar Bar North" };
const TURN = "/api/pilot/agent/turn";
const QUESTION = "How much is left in this bottle?";
const bottle = (n: number): AssistantEntityContext => ({ kind: "bottle", id: `30000000-0000-4000-8000-00000000000${n}`, label: `Reserve, 2021, Bin ${n}` });

let container: HTMLDivElement;
let root: Root;
let server: ReturnType<typeof chatServer>;
let admitted: Map<number, StoredTurnState>;
/** Turns whose answer is lost on the way back, although the server stored them. */
let losing: number;

const button = (name: string) => [...container.querySelectorAll<HTMLButtonElement>("button")]
  .find((item) => item.getAttribute("aria-label") === name || item.textContent?.trim() === name);
const input = () => container.querySelector<HTMLInputElement>('input[placeholder^="Ask about"]')!;
const asked = () => server.sent("POST", TURN).map((item) => item.body!);
const notes = () => [...container.querySelectorAll("[data-resend-context]")].map((item) => item.textContent);
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
async function click(name: string) {
  const target = button(name);
  if (!target) throw new Error(`Not found: ${name}`);
  await act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); });
  await settle();
}
async function ask(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), text);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Ask");
}
async function show(entity: AssistantEntityContext | null, route = "/pilot/service") {
  await act(async () => root.render(<PilotAssistantSheet scope={SCOPE} route={route} selectedEntity={entity} />));
  await settle();
}
async function openChat() {
  await click("Past chats");
  await act(async () => container.querySelector<HTMLButtonElement>(`[data-chat="${CHAT}"] button`)!.click());
  await settle();
}

/** Admits, refuses and replays by the server's own table, over everything its request hash covers. */
function admit(body: Record<string, unknown>): Response {
  const turn = body.turn as number, message = String(body.message);
  const requestHash = JSON.stringify([turn, message, body.screen]);
  const lastTurn = Math.max(0, ...admitted.keys());
  const { outcome } = decideAdmission({ lastTurn, turn, requestHash, stored: admitted.get(turn) ?? null, now: Date.now() });
  if (outcome !== "admitted" && outcome !== "replay") return jsonResponse({ code: outcome, message: ADMISSION_REFUSALS[outcome] }, 409);
  const lost = losing > 0;
  losing -= lost ? 1 : 0;
  admitted.set(turn, { requestHash, status: lost ? "pending" : "answered", admittedAt: Date.now() });
  const before = server.held.get(CHAT);
  server.held.set(CHAT, {
    chat: { ...(before?.chat ?? { ...pastChat(CHAT, message), startKey: String(body.startKey) }), lastTurn: turn },
    turns: [...(before?.turns ?? []).filter((item) => item.turn !== turn),
      storedTurn(turn, { personText: message, ...(lost ? { status: "pending", replyText: null, resultKind: null } as const : {}) })],
  });
  return lost ? jsonResponse({ message: "Not available." }, 503) : jsonResponse(answerJson(CHAT, turn, "300 ml."));
}

beforeEach(async () => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  admitted = new Map();
  losing = 0;
  server = chatServer();
  server.turn.mockImplementation(admit);
  vi.stubGlobal("fetch", server.fetch);
  await show(bottle(1));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a question the server may already hold, asked again after the screen changed", () => {
  it.each([["another bottle", bottle(2), "/pilot/service"], ["no bottle", null, "/pilot/service"], ["another page", null, "/pilot/count"]] as const)(
    "goes again exactly as it was with %s on screen, from the message box and from Send again", async (_what, entity, route) => {
      losing = 1;
      await ask(QUESTION);
      await show(entity, route);
      await click("Ask");
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(ADMISSION_REFUSALS.in_progress);
      await openChat();
      await settle(STALE_PENDING_MS + 10_000);
      await click("Send again");
      expect(container.textContent).toContain("300 ml.");
      const [first, second, third] = asked();
      expect(asked()).toHaveLength(3);
      expect(first.screen).toEqual({ route: "/pilot/service", entity: { kind: "bottle", id: bottle(1).id } });
      expect(second).toEqual(first);
      // The chat has its id by now, which the request hash leaves out.
      expect([third.turn, third.message, third.screen]).toEqual([first.turn, first.message, first.screen]);
    });

  it("says which bottle Retry, Ask and Send again are about, only while the screen names another", async () => {
    losing = 1;
    await ask(QUESTION);
    expect(notes()).toEqual([]);
    await show(bottle(2));
    expect(notes()).toEqual(["Retry asks about Service · Reserve, 2021, Bin 1.",
      "We may already have this question, so Ask sends it as it was, about Service · Reserve, 2021, Bin 1. Start a new chat to ask about what’s on screen now."]);
    await openChat();
    expect(notes()).toEqual([]);
    await settle(STALE_PENDING_MS + 10_000);
    expect(notes()).toEqual(["It was asked about Service · Reserve, 2021, Bin 1."]);
    await show(bottle(1));
    expect(notes()).toEqual([]);
  });

  it("asks about the bottle on screen once the server has said it didn't take the question", async () => {
    server.turn.mockImplementationOnce(() => jsonResponse({ message: "Check the question." }, 400));
    await ask(QUESTION);
    await show(bottle(2));
    expect(notes()).toEqual(["Retry asks about Service · Reserve, 2021, Bin 1."]);
    await click("Ask");
    expect(asked().at(-1)?.screen).toEqual({ route: "/pilot/service", entity: { kind: "bottle", id: bottle(2).id } });
  });

  it("asks the same words about the next bottle as a new question once the first is answered", async () => {
    await ask(QUESTION);
    await show(bottle(2));
    await ask(QUESTION);
    expect(asked().map((body) => [body.turn, (body.screen as { entity: { id: string } }).entity.id])).toEqual([[1, bottle(1).id], [2, bottle(2).id]]);
  });
});

it("wraps a long bottle name in the chip, so the place and reference at its end are never cut", () => {
  const css = readFileSync(join(__dirname, "pilot-assistant.module.css"), "utf8");
  const rule = /\.contextChoice \.contextChip\s*\{([^}]*)\}/.exec(css)?.[1];
  expect(rule).toBeDefined();
  expect(rule).not.toMatch(/nowrap|ellipsis|hidden/);
});
