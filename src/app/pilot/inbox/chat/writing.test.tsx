import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { INBOX_REFUSALS } from "@/domains/pilot/inbox/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { alertText, button, pretendInbox, run, settle, write, type PretendInbox } from "../inbox-test-helpers";
import { ChatScreen } from "./open-chat";

const route = vi.hoisted(() => ({ query: "", replace: vi.fn() }));
const navigation = vi.hoisted(() => ({ replace: (href: string) => route.replace(href) }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(route.query), useRouter: () => navigation }));
/** The picker has its own tests. This one says that one photo is ready, on its way, or gone. */
const picker = vi.hoisted(() => ({ change: (_: { photos: { mediaId: string; description: null }[]; shown: string[] } | null) => {} }));
vi.mock("../../media/photo-picker", () => ({ PhotoPicker: ({ onChange }: { onChange: typeof picker.change }) => { picker.change = onChange; return <p>Picker</p>; } }));

let server: PretendInbox;
beforeEach(async () => {
  route.replace.mockClear();
  server = await pretendInbox();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => undefined);
});
afterEach(async () => {
  await cleanup();
  vi.useRealTimers();
  sessionStorage.clear();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(query: string) {
  route.query = query;
  const page = await mount(<ChatScreen />);
  await settle();
  return page;
}
const press = async (name: string) => { await click(button(name)); await settle(); };
const field = () => document.querySelector("textarea");
async function type(words: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), words);
    field()!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const send = async (words: string) => { await type(words); await press("Send"); };
const wordsOf = (selector: string) => [...document.querySelectorAll(selector)].map((one) => one.querySelector("[class*=bubble]")?.textContent ?? "");
const messages = () => wordsOf("[data-message]");
const outgoing = () => wordsOf("[data-outgoing]");
const keysSent = () => server.sent.filter(({ command }) => command.kind === "send").map(({ operationKey }) => operationKey);
/** What Ana has in the chat. */
async function atAna(chatId: string) {
  const answer = await server.world.reader(server.ana.accountId).read({ view: "chat", id: chatId });
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.value.messages.map((message) => (message.state === "shown" ? message.text : message.state));
}
const talk = () => server.world.openChat(server.ana, server.bo);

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
    await run(server.world, server.ana, { kind: "send", to: { kind: "chat", chatId }, text: "Hi", wine: null, photos: [] });
    await act(async () => requestPilotVisibilityCheck());
    await settle();
    expect(messages()).toEqual(["Ana: Hi"]);
    // `detail` as a finger gives it.
    await act(async () => { button("Send").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); });
    await settle();
    expect(await atAna(chatId)).toEqual(["Hi", "Hello"]);
  });

  it("sends nothing that is empty or can't be stored, and says why", async () => {
    await open(`id=${await talk()}`);
    await send("   ");
    expect(alertText()).toBe("Write something first.");
    await send("a\u0007b");
    expect(alertText()).toContain("can’t be sent");
    expect(field()?.value).toBe("a\u0007b");
    expect(server.sent).toEqual([]);
  });

  it("sends a photo with or without words, and waits for one that isn't ready", async () => {
    const chatId = await talk();
    const photo = { mediaId: await server.world.addPhoto(server.bo.accountId), description: null };
    const page = await open(`id=${chatId}`);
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

describe("a connection that drops", () => {
  it("loses and doubles nothing: the same message goes again until there is an answer, and the next one waits for it", async () => {
    const chatId = await talk();
    const page = await open(`id=${chatId}`);
    server.next = ["saved but lost", "lost", "lost"];
    await send("One");
    await send("Two");
    expect(outgoing()).toEqual(["You: One", "You: Two"]);
    expect(page.textContent).toContain("Not sent yet. We keep trying, and it arrives only once.");
    expect(page.textContent).toContain("Waits for the one before it");
    await press("Try now");
    await act(async () => window.dispatchEvent(new Event("online")));
    await settle();
    expect(await atAna(chatId)).toEqual(["One", "Two"]);
    expect([messages(), outgoing()]).toEqual([["You: One", "You: Two"], []]);
    const keys = keysSent();
    expect(new Set(keys.slice(0, -1)).size).toBe(1);
    expect(keys.at(-1)).not.toBe(keys[0]);
  });

  it("tries again by itself after a while", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["lost"];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await type("Hello");
    await click(button("Send"));
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    expect(await atAna(chatId)).toEqual(["Hello"]);
    expect(keysSent()).toHaveLength(2);
  });

  it("goes on after a reload with the same key", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["saved but lost"];
    await send("Hello");
    await cleanup();
    await open(`id=${chatId}`);
    expect(await atAna(chatId)).toEqual(["Hello"]);
    expect([messages(), outgoing()]).toEqual([["You: Hello"], []]);
    expect(new Set(keysSent()).size).toBe(1);
    await cleanup();
    await open(`id=${chatId}`);
    expect(keysSent()).toHaveLength(2);
  });

  it("stops at a message that was refused, and gives its words back", async () => {
    const chatId = await talk();
    const page = await open(`id=${chatId}`);
    server.next = ["lost", "lost"];
    await send("One");
    await send("Two");
    await run(server.world, server.ana, { kind: "leave", chatId });
    await press("Try now");
    expect(alertText()).toBe(INBOX_REFUSALS.INBOX_CLOSED.message);
    expect(outgoing()).toEqual(["You: One", "You: Two"]);
    await press("Throw it away");
    expect(outgoing()).toEqual(["You: Two"]);
    await press("Change it");
    expect(outgoing()).toEqual([]);
    expect(page.querySelector("form")).toBeNull();
    // The chat has ended, and the draft waits in case it opens again.
    expect(sessionStorage.getItem(`terroir:inbox:v1:${server.bo.accountId}:${chatId}`)).toContain("Two");
  });
});

describe("a first message", () => {
  it("says that it goes as a request, without photos, and leads on to the chat", async () => {
    const page = await open(`with=${server.ana.memberId}`);
    expect(page.textContent).toContain("This goes as a request");
    expect(page.textContent).not.toContain("Photos");
    await send("Hello Ana");
    const [[href]] = route.replace.mock.calls;
    await cleanup();
    await open(href.split("?")[1]);
    expect(messages()).toEqual(["You: Hello Ana"]);
    expect(field()).toBeNull();
  });

  it("goes at once, with photos, to somebody who follows the writer", async () => {
    await server.world.follow(server.ana, server.bo);
    const page = await open(`with=${server.ana.memberId}`);
    expect(page.textContent).not.toContain("this goes as a request");
    expect(page.textContent).toContain("Photos");
  });

  it("opens the chat when there is one", async () => {
    const { chatId } = await write(server.world, server.ana, server.bo, "Hello");
    await open(`with=${server.ana.memberId}`);
    expect(route.replace).toHaveBeenCalledWith(`/pilot/inbox/chat?id=${chatId}`);
  });

  it("can take the place of one that the writer deleted before an answer", async () => {
    const { chatId } = await write(server.world, server.bo, server.ana, "Helo");
    await open(`id=${chatId}`);
    expect(field()).toBeNull();
    await press("More about your message");
    await press("Delete");
    await send("Hello");
    expect(await atAna(chatId)).toEqual(["removed", "Hello"]);
    expect(field()).toBeNull();
  });

  it("says in one way that a person can't be written to, whatever the reason", async () => {
    await server.world.block(server.ana, server.bo);
    const blocked = (await open(`with=${server.ana.memberId}`)).textContent;
    await cleanup();
    expect((await open(`with=${crypto.randomUUID()}`)).textContent).toBe(blocked);
  });

  it("comes after a chat that has ended", async () => {
    const chatId = await talk();
    await run(server.world, server.ana, { kind: "leave", chatId });
    const page = await open(`id=${chatId}`);
    expect(page.querySelector(`a[href="/pilot/inbox/chat?with=${server.ana.memberId}"]`)?.textContent).toBe("Write to them again");
    await act(async () => requestPilotVisibilityCheck());
  });
});
