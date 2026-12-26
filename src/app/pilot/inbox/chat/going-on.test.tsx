import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { INBOX_PAGE } from "@/domains/pilot/inbox/port";
import { click } from "@/test/render";

import { button, pressInSheet, run, settle, write } from "../inbox-test-helpers";
import { again, buttons, focused, late, loseBusy, open, openWithClock, page, server, talk, use } from "./chat-test-helpers";

const failure = () => new Response("<html>", { status: 502 });

describe("where the keyboard goes when a button goes", () => {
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
    await run(server.world, server.bo, messageId ? { kind: "delete", messageId } : { kind: "leave", chatId });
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
    expect([buttons().includes("Leave chat"), focused()]).toEqual([true, "Ana: Hi Bo"]);
  });
});
