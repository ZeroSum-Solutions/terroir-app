import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STALE_PENDING_MS, TURN_STOPPED_TEXT, TURN_UNSURE_TEXT } from "@/domains/agents/conversation/conversation-state";
import { PROPOSAL, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { answerJson, jsonResponse, pastChat, scopeOf, storedTurn } from "./chat-fetch.test-helper";
import { CHAT, OTHER, PENDING, never, openSheet } from "./sheet-harness.test-helper";

const PREPARED = { replyText: "Here’s a delivery to check.", resultKind: "proposal", proposalId: PROPOSAL, proposalStatus: "pending" } as const;
const YEAR = "2019";
const ELSEWHERE = "We may already have this question in a chat of its own.";

let sheet: ReturnType<typeof openSheet>;
const hold = (id: string, ...turns: ReturnType<typeof storedTurn>[]) =>
  sheet.server.held.set(id, { chat: pastChat(id, `First in ${id.slice(-1)}?`, turns.length), turns });
/** The server can't be asked how anything ended. */
const unreadable = () => sheet.server.held.clear();

async function stopLost(text: string) {
  sheet.server.turn.mockImplementationOnce(never);
  await sheet.ask(text);
  await sheet.click("Stop");
  await sheet.settle(4000);
}

beforeEach(async () => {
  sheet = openSheet();
  sheet.answers();
  await sheet.render();
});
afterEach(() => sheet.end());

describe("the same words in another chat", () => {
  it("are asked in the chat they were typed in, and the first question keeps its own key for a new chat", async () => {
    hold(OTHER, storedTurn(1, { replyText: "Which vintage?" }));
    await stopLost(YEAR);
    await sheet.openPast(OTHER);
    expect(sheet.text()).not.toContain(ELSEWHERE);
    await sheet.type(YEAR);
    expect(sheet.text()).toContain(ELSEWHERE);
    await sheet.click("Ask");
    expect(sheet.asked()[1]).toMatchObject({ conversationId: OTHER, turn: 2, message: YEAR });
    expect(sheet.asked()[1]).not.toHaveProperty("startKey");
    expect(sheet.turns()).toHaveLength(2);

    await sheet.click("New chat");
    expect(sheet.input().value).toBe(YEAR);
    await sheet.click("Ask");
    expect(sheet.asked()[2]).toEqual(sheet.asked()[0]);
  });

  it("typed and not sent in one chat stay there when they are sent in another", async () => {
    hold(CHAT, storedTurn(1)); hold(OTHER, storedTurn(1));
    await sheet.openPast(CHAT);
    await sheet.type(YEAR);
    await sheet.openPast(OTHER);
    await sheet.ask(YEAR);
    expect(sheet.input().value).toBe("");
    await sheet.openPast(CHAT);
    expect(sheet.input().value).toBe(YEAR);
  });
});

describe("a follow-up nobody knows the end of", () => {
  beforeEach(async () => {
    hold(CHAT, storedTurn(1)); hold(OTHER, storedTurn(1));
    await sheet.openPast(CHAT);
  });

  /** Asked in CHAT, stopped, and the chat can't be read to see what became of it. */
  async function loseFollowUp() {
    const held = new Map(sheet.server.held);
    unreadable();
    sheet.server.list.mockImplementation(() => jsonResponse({ message: "Down." }, 503));
    await stopLost("Receive six.");
    expect(sheet.input().value).toBe("Receive six.");
    held.forEach((chat, id) => sheet.server.held.set(id, chat));
    sheet.server.list.mockImplementation(() => jsonResponse({ scope: scopeOf(), conversations: [...sheet.server.held.values()].map((item) => item.chat) }));
  }

  it("waits with its words in that chat, and says so once", async () => {
    await loseFollowUp();
    await sheet.click("New chat");
    expect(sheet.input().value).toBe("");
    expect(sheet.text()).toContain("We couldn’t check how your last question in the other chat ended.");
    await sheet.openPast(OTHER);
    expect(sheet.text()).not.toContain("We couldn’t check how your last question");
    await sheet.openPast(CHAT);
    expect(sheet.input().value).toBe("Receive six.");
    await sheet.click("Ask");
    expect(sheet.asked()[1]).toMatchObject({ conversationId: CHAT, turn: 2, message: "Receive six." });
  });

  it("is settled when its chat is opened again and holds it, so it isn't asked twice", async () => {
    await loseFollowUp();
    await sheet.click("New chat");
    hold(CHAT, storedTurn(1), storedTurn(2, { personText: "Receive six.", ...PENDING }));
    await sheet.openPast(CHAT);
    expect(sheet.input().value).toBe("");
    expect(sheet.turns()).toHaveLength(2);
    // Still this browser's own request, so it can finish it instead of only ending it.
    await sheet.settle(STALE_PENDING_MS + 5_000);
    await sheet.click("Send again");
    expect(sheet.asked()[1]).toEqual(sheet.asked()[0]);
  });
});

describe("a follow-up whose answer was lost", () => {
  const RECEIVE = "Receive six bottles";
  const first = storedTurn(1);
  beforeEach(async () => {
    hold(CHAT, first);
    await sheet.openPast(CHAT);
  });

  it("leaves the box once it arrives, even when its chat was opened again before that", async () => {
    sheet.server.turn.mockImplementationOnce(() => jsonResponse({ message: "Not available." }, 503));
    await sheet.ask(RECEIVE);
    await sheet.click("New chat");
    await sheet.openPast(CHAT);
    expect(sheet.input().value).toBe(RECEIVE);
    hold(CHAT, first, storedTurn(2, { personText: RECEIVE, ...PREPARED }));
    await sheet.click("Reload chat");
    expect(sheet.text()).toContain(PREPARED.replyText);
    expect(sheet.input().value).toBe("");
  });

  it("stays in the box when another question took its number", async () => {
    sheet.server.turn.mockImplementationOnce(() => jsonResponse({ message: "Not available." }, 503));
    await sheet.ask(RECEIVE);
    await sheet.click("Reload chat");
    hold(CHAT, first, storedTurn(2, { personText: "From another tab?" }));
    await sheet.click("Reload chat");
    expect(sheet.input().value).toBe(RECEIVE);
    await sheet.click("Ask");
    expect(sheet.asked()[1]).toMatchObject({ conversationId: CHAT, turn: 3, message: RECEIVE });
  });

  it.each([[TURN_UNSURE_TEXT, ""], [TURN_STOPPED_TEXT, RECEIVE]])("that failed with “%s” leaves “%s” in the box", async (replyText, box) => {
    sheet.loseAnswer({ status: "failed", replyText, resultKind: "failed" }, 503);
    await sheet.ask(RECEIVE);
    expect(sheet.input().value).toBe(RECEIVE);
    await sheet.click("Reload chat");
    expect(sheet.text()).toContain(replyText);
    expect(sheet.input().value).toBe(box);
  });

  it("that was refused as asked differently can still be ended after a Retry that failed", async () => {
    sheet.server.turn.mockImplementationOnce(() => {
      hold(CHAT, first, storedTurn(2, { personText: RECEIVE, ...PENDING, overdue: true }));
      return jsonResponse({ code: "changed", message: "Another question was asked here." }, 409);
    });
    await sheet.ask(RECEIVE);
    sheet.server.turn.mockImplementationOnce(() => jsonResponse({ message: "Not available." }, 503));
    await sheet.click("Retry");
    await sheet.click("Reload chat");
    expect(sheet.button("See how it ended")).toBeDefined();
  });
});

describe("a chat that is gone", () => {
  it("leaves words that were never sent in the box, for the person to use or remove", async () => {
    hold(CHAT, storedTurn(1));
    await sheet.openPast(CHAT);
    await sheet.type("Something else");
    unreadable();
    await sheet.click("Reload chat");
    expect(sheet.turns()).toHaveLength(0);
    expect(sheet.input().value).toBe("Something else");
    expect(sheet.asked()).toHaveLength(0);
  });
});

describe("a chat this person may not open any more", () => {
  beforeEach(async () => {
    hold(CHAT, storedTurn(1));
    await sheet.openPast(CHAT);
    await sheet.type(YEAR);
    const real = sheet.server.fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      (url.includes(`/conversations/${CHAT}`) ? Promise.resolve(jsonResponse({ message: "Not allowed." }, 403)) : real(url, init)));
    await sheet.click("Reload chat");
    vi.stubGlobal("fetch", real);
  });

  it("keeps its unsent words out of a new chat, and has them when it can be opened again", async () => {
    expect(sheet.text()).toContain("Not allowed.");
    expect(sheet.turns()).toHaveLength(0);
    expect(sheet.input().value).toBe("");
    await sheet.openPast(CHAT);
    expect(sheet.input().value).toBe(YEAR);
  });
});

describe("a decision made while the chat is being read", () => {
  let answer: (response: Response) => void;
  const chatJson = (...turns: ReturnType<typeof storedTurn>[]) =>
    jsonResponse({ scope: scopeOf(), conversation: { id: CHAT, lastTurn: turns.length }, turns });

  beforeEach(async () => {
    sheet.server.turn.mockImplementationOnce(() => jsonResponse({ scope: scopeOf(), conversation: { id: CHAT, turn: 1 }, message: PREPARED.replyText,
      result: { kind: "proposal", text: PREPARED.replyText, proposal: proposalView({ id: PROPOSAL, status: "pending" }) } }));
    await sheet.ask("Receive six.");
    const real = sheet.server.fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      if (url.includes("/proposals/confirm")) return Promise.resolve(jsonResponse({ scope: scopeOf(), proposal: proposalView({ id: PROPOSAL, status: "executed" }) }));
      if (url.includes(`/conversations/${CHAT}`)) return new Promise<Response>((resolve) => { answer = resolve; });
      return real(url, init);
    });
  });

  it("stays when Reload brings what was stored before it", async () => {
    await sheet.click("Reload chat");
    await sheet.click("Confirm");
    expect(sheet.text()).toContain("Receipt confirmed");
    answer(chatJson(storedTurn(1, PREPARED)));
    await sheet.settle();
    expect(sheet.text()).toContain("Receipt confirmed");
    expect(sheet.text()).not.toContain("waiting for a decision");
  });

  it("stays when a stopped question is looked for", async () => {
    sheet.server.turn.mockImplementationOnce(never);
    await sheet.ask("And now?");
    await sheet.click("Stop");
    await sheet.click("Confirm");
    answer(chatJson(storedTurn(1, PREPARED), storedTurn(2, { personText: "And now?", status: "failed", replyText: TURN_STOPPED_TEXT, resultKind: "failed" })));
    await sheet.settle(4000);
    expect(sheet.turns()).toHaveLength(2);
    expect(sheet.text()).toContain("Receipt confirmed");
  });

  it("can still be made after a Reload that finds nothing new, and gives way to one made elsewhere", async () => {
    await sheet.click("Reload chat");
    answer(chatJson(storedTurn(1, PREPARED)));
    await sheet.settle();
    expect(sheet.button("Confirm")).toBeDefined();
    await sheet.click("Reload chat");
    answer(chatJson(storedTurn(1, { ...PREPARED, proposalStatus: "rejected" })));
    await sheet.settle();
    expect(sheet.button("Confirm")).toBeUndefined();
    expect(sheet.text()).toContain("This was rejected");
  });
});

describe("a question that had arrived after all, and failed", () => {
  const replay = (message: string) => sheet.server.turn.mockImplementationOnce(() => jsonResponse({ scope: scopeOf(), conversation: { id: CHAT, turn: 1 },
    replay: true, message, turn: storedTurn(1, { personText: YEAR, status: "failed", replyText: message, resultKind: "failed" }) }));

  it("gives the words back and doesn't call that an answer", async () => {
    await stopLost(YEAR);
    replay(TURN_STOPPED_TEXT);
    await sheet.click("Ask");
    expect(sheet.text()).toContain(TURN_STOPPED_TEXT);
    expect(sheet.text()).not.toContain("This is the answer it got then.");
    expect(sheet.input().value).toBe(YEAR);
    await sheet.click("Ask");
    expect(sheet.asked()[2]).toMatchObject({ conversationId: CHAT, turn: 2, message: YEAR });
  });

  it("keeps them out of the box when something may have been prepared", async () => {
    await stopLost(YEAR);
    replay(TURN_UNSURE_TEXT);
    await sheet.click("Ask");
    expect(sheet.text()).toContain(TURN_UNSURE_TEXT);
    expect(sheet.input().value).toBe("");
  });
});

it("offers to end an unfinished turn that the server says was asked differently", async () => {
  hold(CHAT, storedTurn(1));
  await sheet.openPast(CHAT);
  sheet.server.turn.mockImplementationOnce(() => {
    hold(CHAT, storedTurn(1), storedTurn(2, { personText: YEAR, ...PENDING, overdue: true }));
    return jsonResponse({ code: "changed", message: "Another question was asked here." }, 409);
  });
  await sheet.ask(YEAR);
  await sheet.click("Reload");
  expect(sheet.input().value).toBe("");
  expect(sheet.button("Send again")).toBeUndefined();
  sheet.server.turn.mockImplementationOnce(() => jsonResponse(answerJson(CHAT, 2, "Found.")));
  await sheet.click("See how it ended");
  expect(sheet.asked()[1]).toEqual({ conversationId: CHAT, turn: 2, recover: true });
});
