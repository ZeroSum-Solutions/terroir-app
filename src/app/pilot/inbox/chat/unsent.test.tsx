import { describe, expect, it, vi } from "vitest";

import { SIGNED_OUT_EVENT } from "@/lib/pilot/navigation-events";
import { cleanup } from "@/test/render";

import { clearInboxDrafts } from "../../setup/setup-api";
import { settle, write } from "../inbox-test-helpers";
import { again, atAna, follow, follows, goesOut, late, open, openList, outgoing, page, press, refusal, send, server, talk, tap, type } from "./chat-test-helpers";

describe("what waits in the tab after a sign-out in another one", () => {
  it.each(["a return to the tab", "a message that is sent"])("is gone from an open chat, and the page doesn't put it back: %s", async (how) => {
    // The navigation does this on every screen, and it isn't on this page.
    window.addEventListener(SIGNED_OUT_EVENT, clearInboxDrafts);
    await open(`id=${await talk()}`);
    server.next = ["lost"];
    await send("Waits");
    await type("Half a sen");
    expect(JSON.stringify({ ...sessionStorage })).toMatch(/Waits.*Half a sen|Half a sen.*Waits/);
    server.signedIn = null;
    if (how === "a return to the tab") await again(); else await press("Send");
    await settle();
    expect({ ...sessionStorage }).toEqual({});
    await cleanup();
    expect({ ...sessionStorage }).toEqual({});
    window.removeEventListener(SIGNED_OUT_EVENT, clearInboxDrafts);
  });
});

describe("the way back from the inbox", () => {
  it("stays when the account is turned off, and so does the question before a sign-out", async () => {
    await open(`id=${await talk()}`);
    server.next = ["lost"];
    await send("Hello Ana");
    await cleanup();
    await server.world.set(server.bo.accountId, { turnedOff: true });
    await openList();
    expect(page()).toContain("This account is turned off.");
    expect([line(), goesOut()]).toEqual(["A message of yours waits for you. Open its chat to see why.", false]);
    await follows("Open that chat");
    expect(outgoing()).toEqual(["You: Hello Ana"]);
  });

  const line = () => [...document.querySelectorAll("p")].map((one) => one.textContent ?? "").find((words) => /of yours|your messages|Messages in/.test(words)) ?? null;

  it.each(["chat", "person"])("says nothing of a message whose answer is only late, and nothing once it has arrived: %s", async (to) => {
    await open(to === "chat" ? `id=${await talk()}` : `with=${server.ana.memberId}`);
    let arrive = () => {};
    server.next = [new Promise((done) => { arrive = () => done(null); })];
    await send("One");
    await cleanup();
    await openList();
    expect(line()).toBeNull();
    arrive();
    await settle();
    await again();
    expect(page()).toContain("You: One");
    expect(line()).toBeNull();
    expect({ ...sessionStorage }).toEqual({});
  });

  it("leads to a message that got no answer, and says so as soon as that is clear", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    let fail = () => {};
    server.next = [new Promise((done) => { fail = () => done("lost"); })];
    await send("One");
    await cleanup();
    await openList();
    fail();
    await settle();
    expect(line()).toBe("We can’t tell yet if a message of yours arrived. We keep trying while its chat is open.");
    expect(document.querySelector(`a[href="/pilot/inbox/chat?id=${chatId}"]`)?.textContent).toBe("Open that chat");
    await follows("Open that chat");
    expect(await atAna(chatId)).toEqual(["One"]);
  });

  it("says so when one was never sent, because the page of the chat was left before its turn", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    const answer = late();
    server.next = [answer.promise];
    await send("One");
    await send("Two");
    await cleanup();
    await openList();
    const words = "A message of yours isn’t sent yet. It goes out while its chat is open.";
    expect([line(), goesOut()]).toEqual([words, false]);
    await answer.arrive();
    expect([line(), await atAna(chatId)]).toEqual([words, ["One"]]);
    await follows("Open that chat");
    expect(await atAna(chatId)).toEqual(["One", "Two"]);
  });

  it("asks to open each chat when they don't all stand the same", async () => {
    await open(`id=${await talk()}`);
    server.next = ["lost"];
    await send("One");
    await cleanup();
    await open(`id=${await server.world.openChat(await server.world.join(), server.bo)}`);
    const answer = late();
    server.next = [answer.promise];
    await send("Two");
    await send("Three");
    await cleanup();
    await openList();
    expect(line()).toBe("Messages in 2 chats are not settled. Open each to see why.");
    await answer.arrive();
  });

  it("doesn't say of one that waits for the person's word that it goes out by itself, when the one before it does", async () => {
    await open(`id=${await talk()}`);
    server.next = ["lost", "lost", "lost", "lost"];
    await send("One");
    await send("Two");
    await press("Leave chat");
    await press("Leave chat");
    await press("Not now");
    await press("Send again");
    expect(page()).toContain("No answer yet");
    await cleanup();
    await openList();
    expect(line()).toBe("A message of yours waits for you. Open its chat to see why.");
  });

  it("chooses nothing for somebody who taps the list just when it comes", async () => {
    const stranger = await server.world.join({ displayName: "Cai" });
    await write(server.world, stranger, server.bo, "May I ask you something?");
    await open(`id=${await talk()}`);
    const answer = late("lost");
    server.next = [answer.promise];
    await send("One");
    await cleanup();
    const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
    await openList("requests");
    now.mockReturnValue(20_000);
    await answer.arrive();
    expect(line()).not.toBeNull();
    const before = server.sent.length;
    await tap("Say yes");
    expect(server.sent).toHaveLength(before);
    now.mockReturnValue(21_000);
    await tap("Say no");
    expect(page()).toContain("This message leaves your inbox.");
  });

  it("loses no tap on the list to an answer that changes nothing there", async () => {
    await write(server.world, await server.world.join({ displayName: "Cai" }), server.bo, "May I ask you something?");
    await open(`id=${await talk()}`);
    const answer = late();
    server.next = [answer.promise];
    await send("One");
    await cleanup();
    const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
    await openList("requests");
    now.mockReturnValue(20_000);
    await answer.arrive();
    expect(line()).toBeNull();
    await tap("Say no");
    expect(page()).toContain("This message leaves your inbox.");
  });

  it("promises nothing for one that waits for the person's word", async () => {
    await open(`id=${await talk()}`);
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await send("One");
    await cleanup();
    await openList();
    expect(line()).toBe("A message of yours waits for you. Open its chat to see why.");
    await cleanup();
    await open(`with=${(await server.world.join()).memberId}`);
    server.next = ["lost"];
    await send("Hello");
    await cleanup();
    await openList();
    expect(line()).toBe("Messages in 2 chats are not settled. Open each to see why.");
    expect([...document.querySelectorAll('a[href*="/chat?"]')].map((one) => one.textContent)).toEqual(expect.arrayContaining(["Open the chat with “One”", "Open the chat with “Hello”"]));
  });

  it.each(["Say no", "Leave chat"])("says nothing any more once a slow \"%s\" has taken it away, and lets the person sign out", async (words) => {
    const answer = late();
    if (words === "Say no") {
      await open(`with=${server.ana.memberId}`);
      server.next = ["lost", "lost", answer.promise];
      await send("One");
      await write(server.world, server.ana, server.bo, "Hi Bo");
      await again();
      await follow();
    } else {
      await open(`id=${await talk()}`);
      server.next = ["lost", answer.promise];
      await send("One");
    }
    await press(words);
    await press(words);
    await cleanup();
    await openList();
    expect([line(), goesOut()]).toEqual(["A message of yours waits for you. Open its chat to see why.", false]);
    await answer.arrive();
    expect(server.sent.at(-1)?.command.kind).toBe("leave");
    expect([line(), goesOut()]).toEqual([null, true]);
  });

  it("has nothing to say about a message that arrived, also when the chat couldn't show it any more", async () => {
    await open(`id=${await talk()}`);
    server.nextRead = [0, 1].map(() => new Response("<html>", { status: 502 }));
    await send("One");
    expect(outgoing()).toEqual(["You: One"]);
    await cleanup();
    await openList();
    expect(line()).toBeNull();
  });
});
