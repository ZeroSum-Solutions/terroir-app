import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { answerJson, chatServer, jsonResponse, pastChat, scopeOf, storedTurn } from "./chat-fetch.test-helper";
import { PilotAssistantSheet, type PilotAssistantSheetProps } from "./pilot-assistant-sheet";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const NEW = "c0000000-0000-0000-0000-000000000002";
const OLD = "c0000000-0000-0000-0000-000000000001";
const FRESH = "c0000000-0000-0000-0000-000000000003";
const LIST = "/api/pilot/agent/conversations";
const TURN = "/api/pilot/agent/turn";
const SCOPE = { ...scopeOf(), venueName: "Cellar Bar North" };
const VENUE_B = "20000000-0000-0000-0000-000000000002";

let container: HTMLDivElement;
let root: Root;
let server: ReturnType<typeof chatServer>;

const panel = () => container.querySelector<HTMLElement>('[role="region"][aria-label="Past chats"]');
const named = (name: string, within: ParentNode = container) => Array.from(within.querySelectorAll<HTMLButtonElement>("button"))
  .find((item) => item.getAttribute("aria-label") === name || item.textContent?.trim() === name);
const row = (id: string) => container.querySelector<HTMLElement>(`[data-chat="${id}"]`);

async function press(target: HTMLElement | null | undefined) {
  if (!target) throw new Error("Nothing to press");
  await act(async () => { target.focus(); target.click(); });
}
const click = (name: string) => press(named(name));
const open = (id: string) => press(row(id)?.querySelector("button"));
const escape = (target: Element) => act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });

async function render(props: Partial<PilotAssistantSheetProps> = {}) {
  await act(async () => root.render(<PilotAssistantSheet scope={SCOPE} route="/pilot/today" {...props} />));
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  server = chatServer([
    { chat: pastChat(NEW, "How much Riesling is left?", 2), turns: [storedTurn(1), storedTurn(2, { replyText: "Two are open." })] },
    { chat: pastChat(OLD, "What is in stock?"), turns: [storedTurn(1, { replyText: "6 sealed." })] },
  ]);
  server.turn.mockImplementation((body) => jsonResponse(answerJson((body.conversationId as string) ?? FRESH, body.turn as number, "Answered.")));
  vi.stubGlobal("fetch", server.fetch);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe("Past chats", () => {
  it("lists the chats, reopens one and asks its next question in it", async () => {
    await render();
    await click("Past chats");
    expect(document.activeElement?.textContent).toBe("Past chats");
    expect(row(NEW)?.textContent).toContain("How much Riesling is left?");
    expect(row(NEW)?.textContent).toContain("2 questions");
    await open(NEW);
    expect(panel()).toBeNull();
    expect(container.textContent).toContain("Two are open.");
    expect(document.activeElement).toBe(named("Past chats"));
    await click("Open bottles");
    expect(server.sent("POST", TURN)[0].body).toMatchObject({ conversationId: NEW, turn: 3 });
  });

  it("keeps the open chat when New chat is chosen: nothing is deleted and it is in the list", async () => {
    await render();
    await click("What's in stock here?");
    server.held.set(FRESH, { chat: pastChat(FRESH, "What's in stock here?"), turns: [storedTurn(1)] });
    await click("New chat");
    expect(server.sent("DELETE")).toEqual([]);
    expect(container.querySelector("[data-turn]")).toBeNull();
    await click("Past chats");
    expect(row(FRESH)?.textContent).toContain("What's in stock here?");
  });

  it("after a refresh offers the newest chat without opening it, and stores nothing in the browser", async () => {
    await render();
    await click("Past chats");
    await open(OLD);
    act(() => root.unmount());
    root = createRoot(container);
    await render();
    expect(container.querySelector("[data-turn]")).toBeNull();
    expect(server.sent("GET", `${LIST}/${NEW}`)).toEqual([]);
    const offer = Array.from(container.querySelectorAll("button")).find((item) => item.textContent?.startsWith("Continue newest chat"));
    expect(offer?.textContent).toContain("How much Riesling is left?");
    await press(offer);
    expect(container.textContent).toContain("Two are open.");
    expect(localStorage).toHaveLength(0);
    expect(sessionStorage).toHaveLength(0);
  });

  it("asks before forgetting, and Keep it goes back to where the person was", async () => {
    await render();
    await click("Past chats");
    await click("Forget: What is in stock?");
    const confirm = row(OLD)!.querySelector('[role="group"]')!;
    expect(confirm.textContent).toContain("This can’t be undone. Stock stays as it is, and so does anything it prepared");
    expect(document.activeElement?.textContent).toBe("Keep it");
    await click("Keep it");
    expect(document.activeElement).toBe(named("Forget: What is in stock?"));
    expect(server.sent("DELETE")).toEqual([]);
  });

  it("forgetting the open chat empties the sheet; forgetting another leaves it", async () => {
    await render();
    await click("Past chats");
    await open(NEW);
    await click("Past chats");
    await click("Forget: What is in stock?");
    await click("Forget chat");
    expect(row(OLD)).toBeNull();
    expect(document.activeElement?.textContent).toBe("Past chats");
    expect(container.querySelectorAll("[data-turn]")).toHaveLength(2);
    await click("Forget: How much Riesling is left?");
    await click("Forget chat");
    expect(server.sent("DELETE").map((item) => item.path)).toEqual([`${LIST}/${OLD}`, `${LIST}/${NEW}`]);
    expect(container.querySelector("[data-turn]")).toBeNull();
    expect(panel()?.textContent).toContain("No past chats here yet.");
  });

  it("shows that it is loading, says when it failed, and tries again", async () => {
    let answer!: (response: Response) => void;
    await render();
    server.list.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await click("Past chats");
    expect(panel()?.querySelector('[role="status"]')?.textContent).toBe("Loading your chats…");
    await act(async () => answer(jsonResponse({ message: "Down." }, 503)));
    expect(panel()?.querySelector('[role="alert"]')?.textContent).toContain("Your past chats couldn’t be loaded.");
    await click("Try again");
    expect(row(OLD)).not.toBeNull();
  });

  it("stays quiet when the first look fails, so asking still works", async () => {
    server.list.mockImplementation(() => jsonResponse({ message: "Not found." }, 404));
    await render();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).not.toContain("Continue newest chat");
  });

  it.each([
    ["the venue changes", () => render({ scope: { ...scopeOf(VENUE_B), venueName: "Tasting Room South" } })],
    ["the person changes", () => act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); })],
  ])("clears the list and aborts its request when %s", async (_label, change) => {
    await render();
    await click("Past chats");
    await click("Back to chat");
    server.list.mockImplementation(() => new Promise(() => {}));
    await click("Past chats");
    expect(row(OLD)).not.toBeNull();
    const reading = server.sent("GET", LIST).at(-1)!;
    await change();
    expect(reading.signal?.aborted).toBe(true);
    expect(panel()).toBeNull();
    expect(container.textContent).not.toContain("How much Riesling is left?");
    await click("Past chats");
    expect(row(OLD)).toBeNull();
  });

  it("holds the rows while a question is on its way", async () => {
    server.turn.mockImplementation(() => new Promise(() => {}));
    await render();
    await click("What's in stock here?");
    await click("Past chats");
    expect(row(OLD)?.querySelector("button")?.disabled).toBe(true);
    expect(panel()?.textContent).toContain("once the current one is ready");
  });

  it("steps back with Escape: the question, then the list, and the panel around it never hears either", async () => {
    const outside = vi.fn();
    window.addEventListener("keydown", outside);
    await render();
    await click("Past chats");
    await click("Forget: What is in stock?");
    await escape(document.activeElement!);
    expect(row(OLD)?.querySelector('[role="group"]')).toBeNull();
    await escape(document.activeElement!);
    window.removeEventListener("keydown", outside);
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(named("Past chats"));
    expect(outside).not.toHaveBeenCalled();
  });

  it("says a chat that is gone can't be opened", async () => {
    await render();
    await click("Past chats");
    server.held.delete(OLD);
    await open(OLD);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("not available here");
    expect(named("Retry")).toBeUndefined();
  });

  it("links a receipt or count from an old chat to Today by its id, and steps aside only when the page may be left", async () => {
    const PROPOSAL = "a0000000-0000-0000-0000-000000000009";
    server.held.get(OLD)!.turns = [storedTurn(1, { resultKind: "proposal", proposalId: PROPOSAL, proposalStatus: "pending" })];
    const onOpenChange = vi.fn();
    await render({ onOpenChange });
    await click("Past chats");
    await open(OLD);
    const link = [...container.querySelectorAll("a")].find((item) => item.textContent === "Open it on Today")!;
    expect(link.getAttribute("href")).toBe(`/pilot/today?businessId=${SCOPE.businessId}&venueId=${SCOPE.venueId}&proposalId=${PROPOSAL}`);
    const hold = (event: Event) => event.preventDefault();
    window.addEventListener("terroir:workspace-navigation", hold);
    await press(link);
    expect(onOpenChange).not.toHaveBeenCalled();
    window.removeEventListener("terroir:workspace-navigation", hold);
    await press(link);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("holds the link to Today while a question is waiting, because leaving could drop it", async () => {
    server.held.get(OLD)!.turns = [storedTurn(1, { resultKind: "proposal", proposalId: "a0000000-0000-0000-0000-000000000009", proposalStatus: "pending" })];
    await render();
    await click("Past chats");
    await open(OLD);
    const link = () => [...container.querySelectorAll("a")].find((item) => item.textContent === "Open it on Today");
    let finish: (response: Response) => void = () => undefined;
    server.turn.mockImplementation(() => new Promise<Response>((resolve) => { finish = resolve; }) as never);
    await click("Open bottles");
    expect(link()).toBeUndefined();
    expect(container.textContent).toContain("You can open it on Today once your question is answered.");
    await act(async () => finish(jsonResponse(answerJson(OLD, 2, "Answered."))));
    expect(link()).toBeDefined();
  });

  it("holds the link to Today while a question that failed can be asked again, and lets it go once it is answered", async () => {
    server.held.get(OLD)!.turns = [storedTurn(1, { resultKind: "proposal", proposalId: "a0000000-0000-0000-0000-000000000009", proposalStatus: "pending" })];
    await render();
    await click("Past chats");
    await open(OLD);
    const link = () => [...container.querySelectorAll("a")].find((item) => item.textContent === "Open it on Today");
    server.turn.mockImplementationOnce(() => jsonResponse({ message: "Down." }, 503));
    await click("Open bottles");
    expect(named("Retry")).toBeDefined();
    expect(link()).toBeUndefined();
    expect(container.textContent).toContain("Your last question hasn’t been answered, and leaving now could lose it.");
    await click("Retry");
    expect(link()).toBeDefined();
  });
});
