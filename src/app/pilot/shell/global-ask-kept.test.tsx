import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSINESS, VENUE } from "@/domains/agents/proposal-view.test-helper";
import { answerJson, chatServer, jsonResponse, pastChat, storedTurn } from "@/components/pilot-assistant/chat-fetch.test-helper";
import type { WorkspaceContext } from "@/domains/personas/workspace-context";
import { usePublishAssistantEntity, type ScreenEntity } from "@/lib/pilot/assistant-entity";
import { confirmAccount } from "@/lib/pilot/page-account";
import { GlobalAskDrawer } from "./global-ask-drawer";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const CHAT = "c0000000-0000-4000-8000-000000000001";
const RECEIVE = "Receive six bottles.";
const CHECKING = "We’re still checking who is signed in.";
const CUT_OFF = "We couldn’t check how your last question ended.";
const bottle = (last: string): ScreenEntity => ({ businessId: BUSINESS, venueId: VENUE, kind: "bottle", id: `30000000-0000-4000-8000-00000000000${last}`, label: `Reserve ${last}` });
const venue = (venueId: string, venueName: string): WorkspaceContext => ({
  kind: "business", tenantId: BUSINESS, tenantName: "Maison Cellar", venueId, venueName,
  capabilities: { receive: true, correct: true, service: true, count: true, collection: false },
});
const A = venue(VENUE, "Cellar Bar North"), B = venue("20000000-0000-4000-8000-000000000002", "Tasting Room South");

let container: HTMLDivElement;
let root: Root;
let server: ReturnType<typeof chatServer>;
let revision = 0;
let chosen: ScreenEntity | null = null;

function Page({ entity }: { entity: ScreenEntity | null }) { usePublishAssistantEntity(entity); return null; }

const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const render = (contexts: WorkspaceContext[], current: WorkspaceContext | null) => act(async () => root.render(
  <><Page entity={chosen} /><GlobalAskDrawer pathname="/pilot/today" contexts={contexts} current={current} sessionRevision={revision} /></>));
const input = () => container.querySelector<HTMLInputElement>('input[type="text"]')!;
const asked = () => server.sent("POST", "/api/pilot/agent/turn").map((item) => item.body!);
async function click(label: string) {
  const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === label || item.getAttribute("aria-label") === label);
  if (!button) throw new Error(`Button not found: ${label}`);
  await act(async () => { button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); });
  await settle();
}
async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), text);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function openPast(id: string) {
  await click("Past chats");
  await act(async () => container.querySelector<HTMLButtonElement>(`[data-chat="${id}"] button`)!.click());
  await settle();
}
const confirm = (account: string) => act(async () => { confirmAccount(account); });
/** What the shell does on a session event: it takes every venue away until the server has said again who may see what. `account` is who the check finds first, if it has an answer by then. */
async function sessionEvent(event: Event, { current = A, account = "person-one" }: { current?: WorkspaceContext; account?: string | null } = {}) {
  await act(async () => { window.dispatchEvent(event); });
  revision += 1;
  await render([], null);
  if (account) await confirm(account);
  await render([A, B], current);
  await click("Ask Terroir");
}
const tabReturn = () => new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } });
async function stopUnfound() {
  server.turn.mockImplementationOnce(() => new Promise(() => {}));
  await type(RECEIVE);
  await click("Ask");
  await click("Stop");
  await settle(4000);
}

beforeEach(async () => {
  vi.useFakeTimers();
  window.dispatchEvent(new Event("terroir:session-changed"));
  chosen = null;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  server = chatServer();
  server.turn.mockImplementation((body) => jsonResponse(answerJson((body.conversationId as string | undefined) ?? CHAT, body.turn as number, "Answered.")));
  vi.stubGlobal("fetch", server.fetch);
  await render([A, B], A);
  await click("Ask Terroir");
  await confirm("person-one");
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("coming back to the browser tab", () => {
  it("keeps a question that wasn't found under its own key, so it can't be prepared twice", async () => {
    await stopUnfound();
    await sessionEvent(tabReturn());
    expect(input().value).toBe(RECEIVE);
    await click("Ask");
    expect(asked()[1]).toEqual(asked()[0]);
  });

  it("keeps it through a second return before Ask Terroir is opened again", async () => {
    await stopUnfound();
    await act(async () => { window.dispatchEvent(tabReturn()); });
    await sessionEvent(tabReturn());
    await click("Ask");
    expect(asked()[1]).toEqual(asked()[0]);
  });

  it("says that a question on its way was cut off, and asks it again only as it was", async () => {
    server.turn.mockImplementationOnce(() => new Promise(() => {}));
    await type(RECEIVE);
    await click("Ask");
    await sessionEvent(tabReturn());
    expect(container.textContent).toContain(CUT_OFF);
    expect(input().value).toBe(RECEIVE);
    await click("Ask");
    expect(asked()[1]).toEqual(asked()[0]);
  });

  it("keeps a failed first question in the box, which goes again as it was", async () => {
    server.turn.mockImplementationOnce(() => jsonResponse({ message: "Not available." }, 503));
    await type(RECEIVE);
    await click("Ask");
    await sessionEvent(tabReturn());
    expect(input().value).toBe(RECEIVE);
    expect(container.textContent).toContain(CUT_OFF);
    // Still said, and still the same question, after another return.
    await sessionEvent(tabReturn());
    expect(container.textContent).toContain(CUT_OFF);
    await click("Ask");
    expect(asked()[1]).toEqual(asked()[0]);
  });

  it("takes a question nobody looked for out of the box once New chat is chosen, and says so", async () => {
    server.turn.mockImplementationOnce(() => new Promise(() => {}));
    await type(RECEIVE);
    await click("Ask");
    await sessionEvent(tabReturn());
    await click("New chat");
    expect(input().value).toBe("");
    expect(container.textContent).toContain("Look in Past chats before you ask it again.");
  });

  it.each([["is gone", null], ["is another one", bottle("2")]])("sends the question about the item it was asked about when the one on screen %s", async (_, next) => {
    chosen = bottle("1");
    await render([A, B], A);
    await stopUnfound();
    expect(asked()[0].screen).toMatchObject({ entity: { id: bottle("1").id } });
    chosen = next;
    await sessionEvent(tabReturn());
    expect(input().value).toBe(RECEIVE);
    expect(container.textContent).toContain("We may already have this question, so Ask sends it as it was, about Today · Reserve 1.");
    expect(container.querySelector<HTMLButtonElement>('[aria-label="New chat"]')?.disabled).toBe(false);
    await click("Ask");
    expect(asked()[1]).toEqual(asked()[0]);
  });

  it("keeps words not sent yet with their chat, and a follow-up on its way with its own", async () => {
    server.held.set(CHAT, { chat: pastChat(CHAT, "First?"), turns: [storedTurn(1)] });
    await openPast(CHAT);
    await type("Half a sent");
    await sessionEvent(tabReturn());
    expect(input().value).toBe("");
    await openPast(CHAT);
    expect(input().value).toBe("Half a sent");

    server.turn.mockImplementationOnce(() => new Promise(() => {}));
    await type(RECEIVE);
    await click("Ask");
    await sessionEvent(tabReturn());
    await openPast(CHAT);
    expect(input().value).toBe(RECEIVE);
  });

  it("holds nothing back once a kept question was answered", async () => {
    await stopUnfound();
    await sessionEvent(tabReturn());
    await click("Ask");
    await sessionEvent(tabReturn());
    await type(RECEIVE);
    await click("Ask");
    expect(asked()[2].startKey).not.toBe(asked()[0].startKey);
  });
});

describe("keeps nothing", () => {
  const nothingKept = async () => {
    expect(input().value).toBe("");
    await type(RECEIVE);
    await click("Ask");
    expect(asked()[1].startKey).not.toBe(asked()[0].startKey);
  };

  it("after a real session change", async () => {
    await stopUnfound();
    await sessionEvent(new Event("terroir:session-changed"));
    await nothingKept();
  });

  it("when the check finds someone else before Ask Terroir is opened", async () => {
    await stopUnfound();
    await sessionEvent(tabReturn(), { account: "person-two" });
    await nothingKept();
  });

  it("when Ask Terroir is opened before the check finds someone else", async () => {
    await stopUnfound();
    await sessionEvent(tabReturn(), { account: null });
    expect(input().value).toBe("");
    await confirm("person-two");
    // Someone else is a session change, which closes the drawer.
    revision += 1;
    await render([A, B], A);
    await click("Ask Terroir");
    await nothingKept();
  });

  it("when nobody knew who asked", async () => {
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await click("Ask Terroir");
    await stopUnfound();
    await sessionEvent(tabReturn(), { account: null });
    expect(container.textContent).not.toContain(CHECKING);
    await confirm("person-two");
    await nothingKept();
  });

  it("for another venue", async () => {
    await stopUnfound();
    await sessionEvent(tabReturn(), { current: B });
    await nothingKept();
  });
});

describe("Ask Terroir opened before the check has an answer", () => {
  it("shows nothing of what was left, says so, and gives it back once the same person is named", async () => {
    await stopUnfound();
    await sessionEvent(tabReturn(), { account: null });
    expect(input().value).toBe("");
    expect(container.textContent).toContain(CHECKING);
    await confirm("person-one");
    expect(input().value).toBe(RECEIVE);
    expect(container.textContent).not.toContain(CHECKING);
    await click("Ask");
    expect(asked()[1]).toEqual(asked()[0]);
  });

  it("keeps waiting through another return", async () => {
    await stopUnfound();
    await sessionEvent(tabReturn(), { account: null });
    await sessionEvent(tabReturn(), { account: null });
    expect(input().value).toBe("");
    await confirm("person-one");
    await click("Ask");
    expect(asked()[1]).toEqual(asked()[0]);
  });

  it("leaves what was typed since in the box, and still knows the question", async () => {
    await stopUnfound();
    await sessionEvent(tabReturn(), { account: null });
    await type("Something else");
    await confirm("person-one");
    expect(input().value).toBe("Something else");
    await type(RECEIVE);
    await click("Ask");
    expect(asked()[1]).toEqual(asked()[0]);
  });

  it("waits for a running question, and keeps the rest out of the chat that it started", async () => {
    await stopUnfound();
    await sessionEvent(tabReturn(), { account: null });
    let answer!: (response: Response) => void;
    server.turn.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await type("Which bottles are open?");
    await click("Ask");
    await confirm("person-one");
    await act(async () => answer(jsonResponse(answerJson(CHAT, 1, "Three."))));
    await settle();
    expect(container.textContent).toContain("Three.");
    expect(input().value).toBe("");
    await click("New chat");
    expect(input().value).toBe(RECEIVE);
    await click("Ask");
    expect(asked()[2]).toEqual(asked()[0]);
  });
});
