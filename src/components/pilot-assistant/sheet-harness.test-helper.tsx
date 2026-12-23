import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { vi } from "vitest";

import { onProposalChanged } from "@/lib/pilot/assistant-events";
import type { ReloadedTurn } from "./assistant-api";
import { answerJson, chatServer, jsonResponse, pastChat, scopeOf, storedTurn } from "./chat-fetch.test-helper";
import { PilotAssistantSheet } from "./pilot-assistant-sheet";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

export const CHAT = "c0000000-0000-0000-0000-000000000001";
export const OTHER = "c0000000-0000-0000-0000-000000000002";
export const PENDING = { status: "pending", replyText: null, resultKind: null } as const;
export const never = () => new Promise<Response>(() => {});

/** The sheet on fake time in front of a server that holds chats in memory. Call `end` after each test. */
export function openSheet() {
  vi.useFakeTimers();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const server = chatServer();
  const changed = vi.fn<() => void>();
  const unsubscribe = onProposalChanged(changed);
  vi.stubGlobal("fetch", server.fetch);
  let props: ComponentProps<typeof PilotAssistantSheet> = { scope: { ...scopeOf(), venueName: "Cellar Bar North" }, route: "/pilot/today" };

  const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const button = (name: string) => Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
    .find((item) => item.getAttribute("aria-label") === name || item.textContent?.trim() === name);
  const input = () => container.querySelector<HTMLInputElement>('input[placeholder^="Ask about"]')!;
  async function press(target: HTMLButtonElement | null | undefined, name = "button") {
    if (!target) throw new Error(`Not found: ${name}`);
    await act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); });
    await settle();
  }
  const click = (name: string) => press(button(name), name);
  async function type(text: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input(), text);
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  const store = (id: string, turn: number, message: string, startKey: string | undefined, end: Partial<ReloadedTurn>) => {
    const before = server.held.get(id), chat = before?.chat ?? { ...pastChat(id, message), ...(startKey ? { startKey } : {}) };
    server.held.set(id, { chat: { ...chat, lastTurn: turn }, turns: [...(before?.turns ?? []), storedTurn(turn, { personText: message, ...end })] });
  };
  return {
    container, server, changed, settle, button, input, press, click, type,
    text: () => container.textContent ?? "",
    turns: () => container.querySelectorAll("[data-turn]"),
    asked: () => server.sent("POST", "/api/pilot/agent/turn").map((item) => item.body!),
    async render(next: Partial<typeof props> = {}) {
      props = { ...props, ...next };
      await act(async () => root.render(<PilotAssistantSheet {...props} />));
      await settle();
    },
    async ask(text: string) {
      await type(text);
      await click("Ask");
    },
    async openPast(id: string) {
      await click("Past chats");
      await press(container.querySelector<HTMLButtonElement>(`[data-chat="${id}"] button`), id);
    },
    /** Every question from here on is answered and stored. A first one starts the chat `first`. */
    answers(text = "Answered.", first = CHAT) {
      server.turn.mockImplementation((body) => {
        const id = (body.conversationId as string | undefined) ?? first;
        store(id, body.turn as number, String(body.message), body.startKey as string | undefined, { replyText: text });
        return jsonResponse(answerJson(id, body.turn as number, text));
      });
    },
    /** The next question is stored as `end`, and its answer never arrives: it hangs, or fails when `status` is given. */
    loseAnswer(end: Partial<ReloadedTurn>, status?: number, first = CHAT) {
      server.turn.mockImplementationOnce((body) => {
        store((body.conversationId as string | undefined) ?? first, body.turn as number, String(body.message), body.startKey as string | undefined, end);
        return status ? jsonResponse({ message: "Not available." }, status) : never();
      });
    },
    end() {
      unsubscribe();
      act(() => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    },
  };
}
