import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { INBOX_PAGE, INBOX_REFUSALS } from "@/domains/pilot/inbox/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click } from "@/test/render";

import { button, pressInSheet, run, settle, write } from "../inbox-test-helpers";
import { again, atAna, buttons, field, focused, late, loseBusy, messages, online, onItsWay, open, openWithClock, outgoing, page, press, refusal, send, server, talk, type, use } from "./chat-test-helpers";

const failure = () => new Response("<html>", { status: 502 });

describe("where the keyboard goes when a button goes", () => {
  it.each([
    ["Try now", "arrives", null], ["Try now", "is refused", refusal("SAFETY_SLOW_DOWN")], ["Stop trying", "arrives by itself", null], ["Stop trying", "is refused by itself", refusal("SAFETY_SLOW_DOWN")],
  ] as const)("goes on at the message from %s when that %s", async (name, _what, answer) => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["lost", "lost", answer];
    await send("One");
    if (answer !== null) await send("Two");
    else await online();
    if (name === "Try now") await use(name);
    else {
      button(name).focus();
      await online();
    }
    expect(focused()).toBe(answer === null ? "You: One" : onItsWay());
  });

  it("moves nobody who has let go of the button before that", async () => {
    await open(`id=${await talk()}`);
    server.next = ["lost"];
    await send("One");
    button("Try now").focus();
    button("Try now").blur();
    await online();
    expect([messages(), focused()]).toEqual([["You: One"], null]);
  });

  it("leaves them on the button of a sheet that has closed", async () => {
    await open(`id=${await talk()}`);
    const opener = button("Block or mute");
    // A browser gives it back while the page is being drawn, and the page doesn't hear of it.
    vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) { this.removeAttribute("open"); opener.focus(); });
    await use("Block or mute");
    await use("Not now");
    expect(document.activeElement).toBe(opener);
    await again();
    expect(document.activeElement).toBe(opener);
  });

  it("goes on from the button of a closed sheet too, when its message is deleted later", async () => {
    const chatId = await talk();
    const { messageId } = await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Hello", wine: null, photos: [] });
    await open(`id=${chatId}`);
    await use("More about the message from Ana");
    const opener = button("Report this message");
    vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) { this.removeAttribute("open"); opener.focus(); });
    await use("Report this message");
    await pressInSheet("Not now");
    await again();
    expect(document.activeElement).toBe(opener);
    await run(server.world, server.ana, { kind: "delete", messageId });
    await again();
    expect(focused()).toMatch(/^Ana: This message was removed/);
  });

  it("takes nobody back who is somewhere else on the screen when a sheet has closed", async () => {
    await open(`id=${await talk()}`);
    const elsewhere = document.body.appendChild(document.createElement("button"));
    vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) { this.removeAttribute("open"); elsewhere.focus(); });
    await use("Block or mute");
    await pressInSheet("Not now");
    await again();
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
    await again();
    expect(focused()).toBeNull();
  });

  it("goes on at the newest message when the chat goes while the person is asked if they want to leave it", async () => {
    const chatId = await talk();
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Hello", wine: null, photos: [] });
    await open(`id=${chatId}`);
    await use("Leave chat");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Leave this chat?");
    await server.world.block(server.ana, server.bo);
    await again();
    expect(focused()).toBe("Ana: Hello");
  });

  it.each(["Delete", "Leave chat", "Say no"])("goes on when a read shows that \"%s\" was saved before its answer comes, or without one", async (name) => {
    const { chatId } = await write(server.world, server.ana, server.bo, "Hi Bo");
    if (name !== "Say no") await run(server.world, server.bo, { kind: "accept", chatId });
    const { messageId } = name !== "Delete" ? { messageId: null } : await run(server.world, server.bo, { kind: "send", to: { kind: "chat", chatId }, text: "Hello", wine: null, photos: [] });
    await open(`id=${chatId}`);
    await use(messageId ? "More about your message" : name);
    const answer = late("lost");
    server.next = [answer.promise];
    await use(name);
    loseBusy();
    await run(server.world, server.bo, messageId ? { kind: "delete", messageId } : { kind: "leave", chatId, onlyRequest: false });
    await again();
    const goal = messageId ? /^You: This message was removed/ : /^Ana: Hi Bo/;
    expect(focused()).toMatch(goal);
    await answer.arrive();
    expect(focused()).toMatch(goal);
  });

  it("goes on at the message that was being read when the earliest ones have come, and their button has gone", async () => {
    const chatId = await talk();
    for (let index = 0; index < INBOX_PAGE + 3; index += 1) await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: `Message ${index}`, wine: null, photos: [] });
    await open(`id=${chatId}`);
    let arrive = () => {};
    server.nextRead = [new Promise((done) => { arrive = () => done(null); })];
    await use("Show earlier messages");
    loseBusy();
    arrive();
    await settle();
    expect(buttons()).not.toContain("Show earlier messages");
    expect(focused()).toBe("Ana: Message 3");
  });

  it("goes on at the message also when its button went while the page was hidden to check the account", async () => {
    await open(`id=${await talk()}`);
    server.next = ["lost"];
    await send("One");
    button("Try now").focus();
    const [answers, account] = [vi.mocked(fetch).getMockImplementation()!, late()];
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === "/api/pilot/account") await account.promise;
      return answers(url, init);
    });
    await again();
    // A browser takes the focus from what it doesn't show.
    act(() => button("Try now").blur());
    await online();
    expect([messages(), focused()]).toEqual([["You: One"], null]);
    await account.arrive();
    expect(focused()).toBe("You: One");
  });

  it("stays on the button for as long as there is no answer", async () => {
    await open(`id=${await talk()}`);
    server.next = ["lost", "lost"];
    await send("One");
    await use("Try now");
    expect(document.activeElement).toBe(button("Try now"));
  });

  it("goes on at the message when a late answer takes its buttons away", async () => {
    await open(`id=${await talk()}`);
    const answer = late();
    server.next = ["lost", answer.promise];
    await send("One");
    await press("Try now");
    await press("Stop trying");
    button("Throw it away").focus();
    await answer.arrive();
    expect([messages(), focused()]).toEqual([["You: One"], "You: One"]);
  });

  it("goes on at the newest message when a half-written one is thrown away", async () => {
    const chatId = await talk();
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Hello", wine: null, photos: [] });
    await open(`id=${chatId}`);
    await type("Half a message");
    await run(server.world, server.ana, { kind: "leave", chatId, onlyRequest: false });
    await again();
    await use("Throw it away");
    expect(focused()).toBe("Ana: Hello");
  });

  it.each([["Change it", "field"], ["Throw it away", "newest"]])("goes where %s leads, also while the chat can't be read", async (name, to) => {
    const chatId = await talk();
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Hello", wine: null, photos: [] });
    const wait = await openWithClock(`id=${chatId}`);
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await type("One");
    await click(button("Send"));
    await wait(100);
    server.nextRead = [failure(), failure()];
    await wait(5_000);
    button(name).focus();
    await click(button(name));
    await wait(100);
    expect(page()).toContain("Try again");
    expect(to === "field" ? document.activeElement === field() : focused() === "Ana: Hello").toBe(true);
  });

  it.each(["has let go of it", "has gone to another window"])("knows who had the way to try again when it goes by itself, and %s before", async (what) => {
    const chatId = await talk();
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Hello", wine: null, photos: [] });
    await open(`id=${chatId}`);
    server.nextRead = [failure()];
    await again();
    const way = button("Try again");
    way.focus();
    if (what === "has let go of it") way.blur();
    // The page hears that the focus went, and the button has it all the same.
    else await act(async () => { way.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    await again();
    expect(way.isConnected).toBe(false);
    expect(focused()).toBe(what === "has let go of it" ? null : "Ana: Hello");
  });

  it("goes on at the message that a link was in when that is deleted, and not at the newest one", async () => {
    const chatId = await talk();
    const wine = await server.world.addWine({ producer: "Clos Exemple", name: "Brut", vintage: 2019 });
    const { messageId } = await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Try this", wine, photos: [] });
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Hello", wine: null, photos: [] });
    await open(`id=${chatId}`);
    document.querySelector<HTMLElement>("[data-message] a")!.focus();
    await run(server.world, server.ana, { kind: "delete", messageId });
    await again();
    expect(focused()).toMatch(/^Ana: This message was removed/);
  });

  it("goes on at the newest message when the way to try again goes by itself", async () => {
    const chatId = await talk();
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Hello", wine: null, photos: [] });
    const wait = await openWithClock(`id=${chatId}`);
    server.nextRead = [failure(), null, failure()];
    await wait(5_000);
    // Also after one that was pressed.
    button("Try again").focus();
    await click(button("Try again"));
    await wait(5_000);
    expect(server.nextRead).toEqual([]);
    button("Try again").focus();
    await wait(10_000);
    expect(page()).not.toContain("Try again");
    expect(focused()).toBe("Ana: Hello");
  });

  it("goes on at the newest message when a later read shows that a yes was saved", async () => {
    const { chatId } = await write(server.world, server.ana, server.bo, "Hi Bo");
    const wait = await openWithClock(`id=${chatId}`);
    server.next = ["saved but lost"];
    server.nextRead = [failure()];
    button("Say yes").focus();
    await click(button("Say yes"));
    await wait(100);
    expect(page()).toContain("we don’t know if this was saved");
    await wait(10_000);
    expect([field() !== null, focused()]).toEqual([true, "Ana: Hi Bo"]);
  });

  it("moves nobody who has gone to another window, and goes on there when they are back", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["lost"];
    await send("One");
    button("Try now").focus();
    // The window loses the focus, and the button keeps it within the page.
    button("Try now").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await online();
    expect([await atAna(chatId), focused()]).toEqual([["One"], "You: One"]);
  });

  it.each([["was turned off", "the same"], ["was turned off", "none"], ["can't find the chat", "the same"], ["can't find the chat", "none"]])("stays where it was on a page that says why, when the tab is shown again, the account %s and the answer is %s", async (why, what) => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["lost", "lost", "lost", "lost"];
    await send("One");
    await send("Two");
    if (why === "was turned off") await server.world.set(server.bo.accountId, { turnedOff: true });
    else server.nextRead = [refusal("INBOX_NOT_FOUND"), refusal("INBOX_NOT_FOUND")];
    await cleanup();
    await open(`id=${chatId}`);
    button("Throw it away").focus();
    const slow = late(what === "none" ? failure() : refusal(why === "was turned off" ? "SETUP_ACTOR_DISABLED" : "INBOX_NOT_FOUND"));
    server.nextRead = [slow.promise as Promise<Response>];
    await again();
    expect([outgoing(), document.activeElement?.textContent]).toEqual([["You: One", "You: Two"], "Throw it away"]);
    await slow.arrive();
    expect([outgoing(), document.activeElement?.textContent]).toEqual([["You: One", "You: Two"], "Throw it away"]);
  });

  it("stays there on the page of a first message too, which comes back by itself once the account is on again", async () => {
    const wait = await openWithClock(`with=${server.ana.memberId}`);
    server.next = ["lost", "lost", "lost", "lost"];
    await type("One");
    await click(button("Send"));
    await server.world.set(server.bo.accountId, { turnedOff: true });
    await act(async () => requestPilotVisibilityCheck());
    await wait(100);
    button("Throw it away").focus();
    await server.world.set(server.bo.accountId, { turnedOff: false });
    server.nextRead = [failure()];
    await act(async () => requestPilotVisibilityCheck());
    await wait(100);
    expect([outgoing(), document.activeElement?.textContent]).toEqual([["You: One"], "Throw it away"]);
    await wait(6_000);
    expect(page()).not.toContain("turned off");
    expect(buttons()).toContain("Send again");
  });

  it("goes on at the next message, and then at why, when the account is turned off and one is thrown away", async () => {
    await open(`id=${await talk()}`);
    server.next = ["lost", "lost", "lost", "lost"];
    await send("One");
    await send("Two");
    await server.world.set(server.bo.accountId, { turnedOff: true });
    await again();
    await use("Throw it away");
    expect([outgoing(), focused()]).toEqual([["You: Two"], onItsWay()]);
    await use("Throw it away");
    expect([outgoing(), focused()]).toEqual([[], INBOX_REFUSALS.SETUP_ACTOR_DISABLED.message.replace(" Nothing was saved.", "")]);
  });
});
