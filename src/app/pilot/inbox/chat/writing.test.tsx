import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { MESSAGE_MAX } from "@/domains/pilot/inbox/port";
import { cleanup } from "@/test/render";

import { alertText, button, run, settle } from "../inbox-test-helpers";
import { again, atAna, buttons, field, messages, open, openTab, outgoing, picker, press, refusal, said, send, server, talk, tap, type } from "./chat-test-helpers";

describe("writing in a chat", () => {
  it("sends what was typed, shows it, and empties the field", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    await send("  Hello \n there ");
    expect(await atAna(chatId)).toEqual(["Hello \n there"]);
    expect([messages(), outgoing(), field()?.value]).toEqual([["You: Hello \n there"], [], ""]);
  });

  it("loses no press on Send when the chat has just moved", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    await type("Hello");
    vi.spyOn(performance, "now").mockReturnValue(10_000);
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Hi", wine: null, photos: [] });
    await again();
    expect(messages()).toEqual(["Ana: Hi"]);
    // Anything else may have come under the finger just now.
    await tap("Leave chat");
    expect(buttons()).not.toContain("Not now");
    await tap("Send");
    expect(await atAna(chatId)).toEqual(["Hi", "Hello"]);
  });

  it.each(["Throw it away", "Change it"])("sends nothing for the second half of a double tap on \"%s\", which may bring Send under the finger", async (name) => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await send("One");
    if (name === "Throw it away") await type("Not ready yet");
    const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
    await tap(name);
    now.mockReturnValue(10_200);
    await tap("Send");
    expect([await atAna(chatId), field()?.value]).toEqual([[], name === "Throw it away" ? "Not ready yet" : "One"]);
    now.mockReturnValue(11_000);
    await tap("Send");
    expect(await atAna(chatId)).toHaveLength(1);
  });

  it("takes a double tap on Send, and keys that are held down, for one press", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
    await type("One");
    await tap("Send");
    button("Send").focus();
    await tap("Send");
    expect([await atAna(chatId), alertText(), document.activeElement]).toEqual([["One"], null, field()]);
    const enter = (more: KeyboardEventInit) => act(async () => { field()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true, ...more })); });
    now.mockReturnValue(20_000);
    await type("Two");
    await enter({});
    now.mockReturnValue(21_000);
    await enter({ repeat: true });
    await settle();
    expect([await atAna(chatId), alertText()]).toEqual([["One", "Two"], null]);
    await tap("Send");
    expect(alertText()).toBe("Write something first.");
  });

  it("works out no time again for a letter that is typed", async () => {
    const chatId = await talk();
    for (const text of ["One", "Two", "Three"]) await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text, wine: null, photos: [] });
    await open(`id=${chatId}`);
    const made = vi.spyOn(Intl, "DateTimeFormat");
    await type("Hello");
    expect(field()?.value).toBe("Hello");
    expect(made).not.toHaveBeenCalled();
  });

  it("keeps no room for the place to write once that has gone", async () => {
    vi.stubGlobal("ResizeObserver", class { constructor(private tell: () => void) {} observe() { queueMicrotask(this.tell); } unobserve() {} disconnect() {} });
    const chatId = await talk();
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Goodbye", wine: null, photos: [] });
    await open(`id=${chatId}`);
    const thread = document.querySelector<HTMLElement>('[aria-label="Messages"]')!.parentElement!;
    expect(thread.style.getPropertyValue("--dock")).not.toBe("");
    await run(server.world, server.ana, { kind: "leave", chatId, onlyRequest: false });
    await again();
    expect([field(), thread.isConnected, thread.style.getPropertyValue("--dock")]).toEqual([null, true, ""]);
  });

  it("sends nothing that is empty or too long, and says why", async () => {
    await open(`id=${await talk()}`);
    await send("   ");
    expect(alertText()).toBe("Write something first.");
    await send("a".repeat(MESSAGE_MAX + 2));
    expect(alertText()).toBe("This is too long for one message. Take out 2 characters.");
    // The browser would cut the end off what is pasted, and say nothing.
    expect(field()?.hasAttribute("maxlength")).toBe(false);
    expect(field()?.value).toHaveLength(MESSAGE_MAX + 2);
    expect(document.activeElement).toBe(field());
    expect(server.sent).toEqual([]);
  });

  it("takes out what can't be stored: a line from a table arrives as it reads", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    await send("Clos Exemple\t2019\r\n3 bottles\u0007");
    expect(await atAna(chatId)).toEqual(["Clos Exemple 2019\n3 bottles"]);
  });

  it("sends with Ctrl and Enter, makes a new line with Enter alone, and leaves the field ready", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    const enter = (more: KeyboardEventInit) => act(async () => { field()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...more })); });
    await type("Hello");
    await enter({});
    await enter({ ctrlKey: true, isComposing: true });
    await settle();
    expect(server.sent).toEqual([]);
    await enter({ ctrlKey: true });
    await settle();
    expect(await atAna(chatId)).toEqual(["Hello"]);
    expect(document.activeElement).toBe(field());
  });

  it("says to somebody who can't see it that their message was sent", async () => {
    await open(`id=${await talk()}`);
    expect(said()).toBe("");
    await send("Hello");
    expect(said()).toBe("Your message was sent");
  });

  it("sends a photo with or without words, and waits for one that isn't ready", async () => {
    const chatId = await talk();
    const photo = { mediaId: await server.world.addPhoto(server.bo.accountId), description: null };
    const page = await open(`id=${chatId}`);
    await press("Photos");
    await act(async () => picker.change(null));
    await press("Send");
    expect(alertText()).toContain("A photo isn’t ready.");
    // It is said of these photos, and goes with them.
    await press("Take out the photos");
    expect([alertText(), field()?.getAttribute("aria-invalid")]).toEqual([null, null]);
    await press("Photos");
    await act(async () => picker.change(null));
    await press("Send");
    expect(alertText()).toContain("A photo isn’t ready.");
    await act(async () => picker.change({ photos: [photo], shown: [] }));
    await press("Send");
    expect(page.querySelectorAll("img")).toHaveLength(1);
    expect(page.textContent).not.toContain("Picker");
    expect(await atAna(chatId)).toEqual([null]);
  });

  it("says what the way out of the photos does, and goes to them when they open", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    await press("Photos");
    expect(document.activeElement?.textContent).toBe("Picker");
    expect(buttons()).toContain("Close photos");
    await act(async () => picker.change(null));
    expect(buttons()).toContain("Take out the photos");
    await act(async () => picker.change({ photos: [{ mediaId: crypto.randomUUID(), description: null }], shown: [] }));
    await press("Take out the photos");
    await send("Only words");
    expect(await atAna(chatId)).toEqual(["Only words"]);
  });

  it("has a short way to the field for a keyboard, and none where there is no field", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    await press("Go to the place to write");
    expect(document.activeElement).toBe(field());
    // The field follows the direction of what is typed.
    expect(field()?.dir).toBe("auto");
    await run(server.world, server.ana, { kind: "leave", chatId, onlyRequest: false });
    await again();
    expect(() => button("Go to the place to write")).toThrow();
  });

  it("keeps what was typed through a reload, for this account and this chat alone", async () => {
    const [chatId, cy] = [await talk(), await server.world.join()];
    const other = await server.world.openChat(cy, server.bo);
    await open(`id=${chatId}`);
    await type("Not done yet");
    await cleanup();
    await open(`id=${other}`);
    expect(field()?.value).toBe("");
    await cleanup();
    await open(`id=${chatId}`);
    expect(field()?.value).toBe("Not done yet");
    await cleanup();
    server.signedIn = server.ana.accountId;
    window.dispatchEvent(new Event("terroir:session-changed"));
    await open(`id=${chatId}`);
    expect(field()?.value).toBe("");
  });
});

describe("two chats in one tab", () => {
  it.each([
    ["id", async () => [await talk(), await server.world.openChat(await server.world.join({ displayName: "Cy" }), server.bo)]],
    ["with", async () => [server.ana.memberId, (await server.world.join({ displayName: "Cy" })).memberId]],
  ] as const)("never sends what was typed for one person to another (%s)", async (by, make) => {
    const [ana, cy] = await make();
    const turnTo = await openTab();
    await turnTo(`${by}=${ana}`);
    await type("Only for Ana");
    await turnTo(`${by}=${cy}`);
    expect(field()?.value).toBe("");
    await press("Send");
    expect(server.sent).toEqual([]);
    await turnTo(`${by}=${ana}`);
    expect(field()?.value).toBe("Only for Ana");
  });
});
