import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSINESS, VENUE } from "@/domains/agents/proposal-view.test-helper";
import { answerJson, chatServer, jsonResponse, pastChat, splitChatList, storedTurn } from "@/components/pilot-assistant/chat-fetch.test-helper";
import type { WorkspaceContext } from "@/domains/personas/workspace-context";
import { usePublishAssistantEntity, type ScreenEntity } from "@/lib/pilot/assistant-entity";
import { GlobalAskDrawer } from "./global-ask-drawer";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const VENUE_B = "20000000-0000-4000-8000-000000000002";
const OTHER_BUSINESS = "10000000-0000-4000-8000-0000000000ff";
const CHAT = "c0000000-0000-4000-8000-000000000001";
const LOST = "c0000000-0000-4000-8000-000000000002";
const REMOVE = "Remove from question: Reserve, 2021, Bin A5";
const venue = (venueId: string, venueName: string): WorkspaceContext => ({
  kind: "business", tenantId: BUSINESS, tenantName: "Maison Cellar", venueId, venueName,
  capabilities: { receive: true, correct: true, service: true, count: true, collection: false },
});
const A = venue(VENUE, "Cellar Bar North"), B = venue(VENUE_B, "Tasting Room South");
const first: ScreenEntity = { businessId: BUSINESS, venueId: VENUE, kind: "bottle", id: "30000000-0000-4000-8000-000000000001", label: "Reserve, 2021, Bin A5" };
const second: ScreenEntity = { ...first, id: "30000000-0000-4000-8000-000000000002", label: "Blanc, 2022, Rack 2" };
const ROUTE = "/pilot/service";
const withBottle = (entity: ScreenEntity) => ({ route: ROUTE, entity: { kind: "bottle", id: entity.id } });

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;

function Page({ entity }: { entity: ScreenEntity | null }) { usePublishAssistantEntity(entity); return null; }
const render = (entity: ScreenEntity | null, current = A) => act(async () => root.render(
  <><Page entity={entity} /><GlobalAskDrawer pathname={ROUTE} contexts={[A, B]} current={current} sessionRevision={0} /></>));
const find = (label: string) => [...container.querySelectorAll<HTMLButtonElement>("button")]
  .find((item) => item.textContent?.trim() === label || item.getAttribute("aria-label") === label);
const click = (label: string) => act(async () => { const button = find(label); if (!button) throw new Error(`Button not found: ${label}`); button.click(); });
const chip = () => container.querySelector('[data-testid="assistant-context-badge"]')?.textContent;
const screens = () => fetchMock.mock.calls.map(([, init]) => (JSON.parse(String((init as RequestInit).body)) as { screen: unknown }).screen);
const answers = (turn = 1, venueId = VENUE) => fetchMock.mockResolvedValueOnce(jsonResponse(answerJson(CHAT, turn, `Answer ${turn}.`, venueId)));
const notes = () => [...container.querySelectorAll("[data-resend-context]")].map((item) => item.textContent);
const describedBy = (label: string) => container.querySelector(`[id="${find(label)?.getAttribute("aria-describedby")}"]`)?.textContent;
const openPast = async (id: string) => {
  await click("Past chats");
  await act(async () => container.querySelector<HTMLButtonElement>(`[data-chat="${id}"] button`)!.click());
};
async function ask(text: string) {
  const box = container.querySelector<HTMLInputElement>('input[type="text"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Ask");
}
const fails = () => fetchMock.mockResolvedValueOnce(jsonResponse({ message: "Unavailable." }, 503));

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", splitChatList(fetchMock));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe("asking about what is on screen", () => {
  it("names the chosen bottle and sends its kind and id with the question", async () => {
    answers();
    await render(first);
    await click("Ask Terroir");
    expect(chip()).toBe("Service · Reserve, 2021, Bin A5");
    await click("Which bottles are open?");
    expect(screens()).toEqual([withBottle(first)]);
  });

  it("sends the page only for the question after the bottle is removed, then names it again", async () => {
    answers(1); answers(2);
    await render(first);
    await click("Ask Terroir");
    await click("Remove from question: Reserve, 2021, Bin A5");
    expect(chip()).toBe("Service");
    expect(find("Remove from question: Reserve, 2021, Bin A5")).toBeUndefined();
    expect(document.activeElement).toBe(container.querySelector('input[type="text"]'));
    await click("Which bottles are open?");
    expect(chip()).toBe("Service · Reserve, 2021, Bin A5");
    await click("Open bottles");
    expect(screens()).toEqual([{ route: ROUTE }, withBottle(first)]);
  });

  it("names the next bottle chosen after one was removed", async () => {
    answers();
    await render(first);
    await click("Ask Terroir");
    await click("Remove from question: Reserve, 2021, Bin A5");
    await render({ ...first });
    expect(chip()).toBe("Service");
    await render(second);
    expect(chip()).toBe("Service · Blanc, 2022, Rack 2");
    await click("Which bottles are open?");
    expect(screens()).toEqual([withBottle(second)]);
  });

  it("asks a failed question again without the bottle, from the message box too", async () => {
    fails(); answers();
    await render(first);
    await click("Ask Terroir");
    await click("Remove from question: Reserve, 2021, Bin A5");
    await click("Which bottles are open?");
    expect(chip()).toBe("Service");
    await click("Ask");
    expect(screens()).toEqual([{ route: ROUTE }, { route: ROUTE }]);
    expect(chip()).toBe("Service · Reserve, 2021, Bin A5");
  });

  it("keeps a removal made while an earlier question is on its way for the next one", async () => {
    let answer!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { answer = resolve; }));
    answers(2);
    await render(first);
    await click("Ask Terroir");
    await click("Which bottles are open?");
    await click("Remove from question: Reserve, 2021, Bin A5");
    await act(async () => { answer(jsonResponse(answerJson(CHAT, 1, "Answer 1."))); });
    expect(chip()).toBe("Service");
    await click("Open bottles");
    expect(screens()).toEqual([withBottle(first), { route: ROUTE }]);
  });

  it("keeps a bottle removed while a second question fails and the drawer is closed and reopened", async () => {
    answers(1); fails(); answers(2); answers(3);
    await render(first);
    await click("Ask Terroir");
    await click("Which bottles are open?");
    await click(REMOVE);
    await click("Open bottles");
    await click("Close Ask Terroir");
    await click("Ask Terroir");
    expect(chip()).toBe("Service");
    await click("Ask");
    expect(chip()).toBe("Service · Reserve, 2021, Bin A5");
    await click("Open bottles");
    expect(screens()).toEqual([withBottle(first), { route: ROUTE }, { route: ROUTE }, withBottle(first)]);
  });

  it("keeps a bottle removed when its question fails and a past chat is opened, and after a lost answer is found there", async () => {
    const chats = chatServer([{ chat: pastChat(CHAT, "What is in stock?"), turns: [storedTurn(1)] }]);
    vi.stubGlobal("fetch", chats.fetch);
    await render(first);
    await click("Ask Terroir");
    await click(REMOVE);
    await click("Which bottles are open?");
    const { startKey, message } = chats.sent("POST", "/api/pilot/agent/turn")[0].body as { startKey: string; message: string };
    const open = async (id: string) => {
      await click("Past chats");
      await act(async () => container.querySelector<HTMLButtonElement>(`[data-chat="${id}"] button`)!.click());
    };
    await open(CHAT);
    expect(container.textContent).toContain("Reply 1.");
    expect(chip()).toBe("Service");
    // Nobody knows whether it arrived, so asked again it goes under its own key. It is answered, and the answer lost on the way.
    await click("New chat");
    chats.turn.mockImplementationOnce((body) => {
      chats.held.set(LOST, { chat: { ...pastChat(LOST, message), startKey: String(body.startKey) }, turns: [storedTurn(1, { personText: message })] });
      return jsonResponse({ message: "Unavailable." }, 503);
    });
    await click("Which bottles are open?");
    expect(chats.sent("POST", "/api/pilot/agent/turn")[1].body?.startKey).toBe(startKey);
    expect(chip()).toBe("Service");
    await open(LOST);
    expect(chip()).toBe("Service · Reserve, 2021, Bin A5");
  });

  it("keeps a bottle removed when its question is found stored as failed", async () => {
    const chats = chatServer();
    vi.stubGlobal("fetch", chats.fetch);
    chats.turn.mockImplementationOnce((body) => {
      const message = String(body.message);
      chats.held.set(LOST, { chat: { ...pastChat(LOST, message), startKey: String(body.startKey) },
        turns: [storedTurn(1, { personText: message, status: "failed", replyText: null, resultKind: null })] });
      return jsonResponse({ message: "Unavailable." }, 503);
    });
    await render(first);
    await click("Ask Terroir");
    await click(REMOVE);
    await click("Which bottles are open?");
    await click("Past chats");
    await act(async () => container.querySelector<HTMLButtonElement>(`[data-chat="${LOST}"] button`)!.click());
    expect(chats.sent("GET").filter((item) => item.path.endsWith(LOST))).toHaveLength(1);
    expect(chip()).toBe("Service");
  });

  it("isn't used up by Enter pressed while an earlier question is waiting", async () => {
    let answer!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { answer = resolve; }));
    answers(2);
    await render(first);
    await click("Ask Terroir");
    await click("Which bottles are open?");
    await click(REMOVE);
    await act(async () => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await act(async () => { answer(jsonResponse(answerJson(CHAT, 1, "Answer 1."))); });
    expect(chip()).toBe("Service");
    await click("Open bottles");
    expect(screens()).toEqual([withBottle(first), { route: ROUTE }]);
  });

  it("isn't used up by a question asked before it, when nothing was chosen yet", async () => {
    let answer!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { answer = resolve; }));
    await render(null);
    await click("Ask Terroir");
    await click("Which bottles are open?");
    await render(first);
    await click(REMOVE);
    await act(async () => { answer(jsonResponse(answerJson(CHAT, 1, "Answer 1."))); });
    expect(chip()).toBe("Service");
  });

  it("stays removed while the page checks or renames the same bottle, not for the next person", async () => {
    await render(first);
    await click("Ask Terroir");
    await click(REMOVE);
    await render(null);
    await render({ ...first, label: "Reserve, 2021, Rack 9" });
    expect(chip()).toBe("Service");
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await render(null);
    await render(first);
    await click("Ask Terroir");
    expect(chip()).toBe("Service · Reserve, 2021, Bin A5");
  });

  it("says aloud when what the next question is about changes", async () => {
    const said = () => container.querySelector('[data-context-change][aria-live="polite"]')?.textContent;
    await render(first);
    await click("Ask Terroir");
    expect(said()).toBe("");
    await click(REMOVE);
    expect(said()).toBe("Your next question is about the Service page only.");
    await render(second);
    expect(said()).toBe("Your next question is about Service · Blanc, 2022, Rack 2.");
  });

  it("retries with the screen the question was asked from, after the choice moves on or is removed", async () => {
    fails(); fails(); answers();
    await render(first);
    await click("Ask Terroir");
    await click("Which bottles are open?");
    await render(second);
    await click("Retry");
    await click("Remove from question: Blanc, 2022, Rack 2");
    await click("Retry");
    expect(screens()).toEqual([withBottle(first), withBottle(first), withBottle(first)]);
  });

  const STARTER_NOTE = "We may already have “Which bottles are open?”, so tapping it sends it as it was, about Service · Reserve, 2021, Bin A5. Start a new chat to ask about what’s on screen now.";
  it.each([["another bottle was chosen", () => render(second), withBottle(second)], ["its bottle was removed", () => click(REMOVE), { route: ROUTE }]] as const)(
    "says which bottle a starter is about before it is tapped again after %s, with other text in the box", async (_when, change, now) => {
      fails(); fails(); answers();
      await render(first);
      await click("Ask Terroir");
      await click("Which bottles are open?");
      expect(notes()).toEqual([]);
      await change();
      // The starter's own words are in the message box now, so the note there covers both.
      expect(notes().filter((note) => note?.startsWith("We may already have"))).toHaveLength(1);
      expect(describedBy("Which bottles are open?")).toContain("about Service · Reserve, 2021, Bin A5");
      await ask("Something else");
      expect(notes()).toEqual([STARTER_NOTE]);
      expect(describedBy("Which bottles are open?")).toBe(STARTER_NOTE);
      expect(describedBy("What's in stock here?")).toBeUndefined();
      await click("Which bottles are open?");
      expect(screens()).toEqual([withBottle(first), now, withBottle(first)]);
      expect(notes()).toEqual([]);
    });

  it("asks a starter about what is on screen in a new chat, as its note says", async () => {
    fails(); fails(); answers();
    await render(first);
    await click("Ask Terroir");
    await click("Which bottles are open?");
    await render(second);
    await ask("Something else");
    await click("New chat");
    expect(notes()).toEqual([]);
    await click("Which bottles are open?");
    expect(screens().at(-1)).toEqual(withBottle(second));
  });

  it("names the short button when a chat is open, and says nothing while the screen names the same bottle", async () => {
    answers(1); fails(); fails();
    await render(first);
    await click("Ask Terroir");
    await ask("Hello");
    await click("Open bottles");
    await ask("Something else");
    expect(notes()).toEqual([]);
    await render(second);
    // Both lost questions were about the first bottle: the starter, and the one in the message box.
    expect(notes()).toEqual([expect.stringContaining("Retry asks about"), expect.stringContaining("We may already have “Open bottles”, so tapping it"),
      expect.stringContaining("We may already have this question")]);
    expect(describedBy("Open bottles")).toBe(notes()[1]);
  });

  it.each(["answered", "pending"] as const)("keeps a bottle removed when the turn the server holds, now %s, is another tab's", async (status) => {
    const chats = chatServer([{ chat: pastChat(CHAT, "What is in stock?"), turns: [storedTurn(1)] }]);
    vi.stubGlobal("fetch", chats.fetch);
    await render(first);
    await click("Ask Terroir");
    await openPast(CHAT);
    await click(REMOVE);
    const store = (now: "answered" | "pending", personText: string) => chats.held.set(CHAT, {
      chat: { ...pastChat(CHAT, "What is in stock?"), lastTurn: 2 },
      turns: [storedTurn(1), storedTurn(2, { personText, ...(now === "pending" ? { status: now, replyText: null, resultKind: null } : {}) })],
    });
    chats.turn.mockImplementationOnce((body) => {
      store(status, String(body.message));
      return jsonResponse({ code: "changed", message: "Changed." }, 409);
    });
    await click("Open bottles");
    await click("Reload chat");
    expect(chip()).toBe("Service");
    if (status === "answered") return;
    store("answered", "Which bottles are open?");
    await click("Reload chat");
    expect(container.textContent).toContain("Reply 2.");
    expect(chip()).toBe("Service");
  });

  it("retries without a bottle when it was asked without one", async () => {
    fails(); answers();
    await render(first);
    await click("Ask Terroir");
    await click("Remove from question: Reserve, 2021, Bin A5");
    await click("Which bottles are open?");
    await render(second);
    await click("Retry");
    expect(screens()).toEqual([{ route: ROUTE }, { route: ROUTE }]);
  });

  it.each([
    ["venue", { ...first, venueId: VENUE_B }], ["business", { ...first, businessId: OTHER_BUSINESS }],
  ])("never sends or names a bottle from another %s", async (_where, entity) => {
    answers();
    await render(entity);
    await click("Ask Terroir");
    expect(chip()).toBe("Service");
    await click("Which bottles are open?");
    expect(screens()).toEqual([{ route: ROUTE }]);
  });

  it("sends none after the venue is switched", async () => {
    answers(1, VENUE_B);
    await render(first);
    await click("Ask Terroir");
    await render(first, B);
    await click("Ask Terroir");
    expect(chip()).toBe("Service");
    await click("Which bottles are open?");
    expect(screens()).toEqual([{ route: ROUTE }]);
  });

  it("sends none after signing out, and keeps the bottle when only the tab was left", async () => {
    answers(1); answers(1);
    await render(first);
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
    await click("Ask Terroir");
    await click("Which bottles are open?");
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await click("Ask Terroir");
    expect(chip()).toBe("Service");
    await click("Which bottles are open?");
    expect(screens()).toEqual([withBottle(first), { route: ROUTE }]);
  });

  it.each([["delivery", "Delivery DOC-204"], ["package", "Reserve, 2021, 750 ml"]] as const)("carries a chosen %s the same way", async (kind, label) => {
    answers();
    await render({ ...first, kind, label });
    await click("Ask Terroir");
    expect(chip()).toBe(`Service · ${label}`);
    await click("Which bottles are open?");
    expect(screens()).toEqual([{ route: ROUTE, entity: { kind, id: first.id } }]);
  });

  it("shows words, not an id, when the page has no name for it", async () => {
    await render({ ...first, label: first.id });
    await click("Ask Terroir");
    expect(chip()).toBe("Service · This bottle");
    expect(container.innerHTML).not.toContain(first.id);
  });
});
