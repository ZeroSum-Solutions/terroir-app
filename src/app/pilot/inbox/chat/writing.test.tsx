import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { INBOX_REFUSALS, MESSAGE_MAX } from "@/domains/pilot/inbox/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { clearSetupStorage } from "../../setup/setup-api";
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
const again = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
const buttons = () => [...document.querySelectorAll("button")].map((one) => one.textContent);
const refusal = (code: keyof typeof INBOX_REFUSALS) => Response.json({ code, message: "From the server." }, { status: INBOX_REFUSALS[code].status });
/** Goes where the page has just sent the person. */
async function follow() {
  const [href] = route.replace.mock.calls.at(-1)!;
  await cleanup();
  return open(href.split("?")[1]);
}
/** What Bo wrote to Ana and Ana can see, over all their chats. */
async function requestsOfAna() {
  const answer = await server.world.reader(server.ana.accountId).read({ view: "requests" });
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.value.rows.map(({ last }) => (last?.state === "shown" ? last.text : last?.state));
}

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
    await again();
    expect(messages()).toEqual(["Ana: Hi"]);
    // `detail` as a finger gives it.
    await act(async () => { button("Send").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); });
    await settle();
    expect(await atAna(chatId)).toEqual(["Hi", "Hello"]);
  });

  it("sends nothing that is empty or too long, and says why", async () => {
    await open(`id=${await talk()}`);
    await send("   ");
    expect(alertText()).toBe("Write something first.");
    await send("a".repeat(MESSAGE_MAX + 2));
    expect(alertText()).toBe("This is too long for one message. Take out 2 characters.");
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
    const page = await open(`id=${await talk()}`);
    const said = () => page.querySelector('[role="status"].sr-only')?.textContent;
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
    expect(page.textContent).toContain("we can’t tell if this arrived.");
    expect(page.textContent).toContain("Waits for the one before it");
    button("Try now").focus();
    await press("Try now");
    // It stays there through each try, also those that the page makes by itself.
    expect(document.activeElement).toBe(button("Try now"));
    await act(async () => window.dispatchEvent(new Event("online")));
    await settle();
    expect(await atAna(chatId)).toEqual(["One", "Two"]);
    expect([messages(), outgoing()]).toEqual([["You: One", "You: Two"], []]);
    const keys = keysSent();
    expect(new Set(keys.slice(0, -1)).size).toBe(1);
    expect(keys.at(-1)).not.toBe(keys[0]);
  });

  it("tries again by itself, less and less often, until there is an answer", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["lost", "lost", "lost", "lost", "lost", "lost"];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await type("Hello");
    await click(button("Send"));
    const triesAfter = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); return keysSent().length; };
    expect([await triesAfter(1_000), await triesAfter(1_500), await triesAfter(5_100), await triesAfter(15_100), await triesAfter(30_100), await triesAfter(27_000), await triesAfter(4_000)])
      .toEqual([1, 2, 3, 4, 5, 5, 6]);
    await triesAfter(31_000);
    expect(await atAna(chatId)).toEqual(["Hello"]);
    expect(new Set(keysSent()).size).toBe(1);
  });

  it("gives up waiting for one answer after a time, so that a request that hangs is no end", async () => {
    await open(`id=${await talk()}`);
    await send("Hello");
    const calls = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST");
    expect(calls.map(([, init]) => init?.signal)).toEqual([expect.any(AbortSignal)]);
  });

  it.each([
    ["an answer from something in front of the server", () => new Response("<html>", { status: 502 })],
    ["a sign-in that ended", () => refusal("SETUP_AUTH_REQUIRED")],
  ])("takes %s for no answer: it may have arrived", async (_what, answer) => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["saved but lost", answer()];
    await send("Hello");
    await press("Try now");
    expect(alertText()).toBeNull();
    await press("Try now");
    expect(await atAna(chatId)).toEqual(["Hello"]);
    expect(new Set(keysSent()).size).toBe(1);
  });

  it("lets nothing past a message that was refused, and sends that one again when the person wants it", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["lost", "lost", refusal("SAFETY_SLOW_DOWN")];
    await send("One");
    await send("Two");
    await press("Try now");
    expect(alertText()).toBe(INBOX_REFUSALS.SAFETY_SLOW_DOWN.message);
    expect(await atAna(chatId)).toEqual([]);
    await press("Send again");
    expect(await atAna(chatId)).toEqual(["One", "Two"]);
    expect(new Set(keysSent()).size).toBe(2);
  });

  it("is not undone by an answer that comes after the page was left", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    let arrive = () => {};
    server.next = [new Promise((done) => { arrive = () => done(null); })];
    await send("One");
    await cleanup();
    await open(`id=${chatId}`);
    await type("A new draft");
    arrive();
    await settle();
    await cleanup();
    await open(`id=${chatId}`);
    expect(field()?.value).toBe("A new draft");
    expect(await atAna(chatId)).toEqual(["One"]);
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

  it("gives the words of a refused message back to the field", async () => {
    await open(`id=${await talk()}`);
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await send("One");
    await type("and more");
    await press("Change it");
    expect([outgoing(), field()?.value]).toEqual([[], "One\nand more"]);
  });

  it("keeps the words on the page when the chat has ended, and takes them along to the next one", async () => {
    const chatId = await talk();
    const page = await open(`id=${chatId}`);
    server.next = ["lost", "lost"];
    await send("One");
    await send("Two");
    await run(server.world, server.ana, { kind: "leave", chatId });
    await press("Try now");
    expect(alertText()).toBe(INBOX_REFUSALS.INBOX_CLOSED.message);
    expect(outgoing()).toEqual(["You: One", "You: Two"]);
    expect(page.querySelector("form")).toBeNull();
    // There is nowhere to change it, and no use in sending it again.
    expect(buttons()).not.toContain("Change it");
    expect(buttons()).not.toContain("Send again");
    await press("Throw it away");
    expect(outgoing()).toEqual(["You: Two"]);
    const link = [...page.querySelectorAll("a")].find((one) => one.textContent === "Write to them again")!;
    link.addEventListener("click", (event) => event.preventDefault());
    await click(link);
    await cleanup();
    await open(link.getAttribute("href")!.split("?")[1]);
    expect(field()?.value).toBe("Two");
    await cleanup();
    await open(`id=${chatId}`);
    expect(outgoing()).toEqual([]);
  });

  it("shows a half-written message when the chat has ended, until the person throws it away", async () => {
    const chatId = await talk();
    const page = await open(`id=${chatId}`);
    await type("I wanted to say");
    await run(server.world, server.ana, { kind: "leave", chatId });
    await again();
    expect(page.textContent).toContain("You were writing this. It isn’t sent.I wanted to say");
    await press("Throw it away");
    expect(page.textContent).not.toContain("I wanted to say");
  });

  it("goes with the person who signs out", async () => {
    await open(`id=${await talk()}`);
    server.next = ["lost"];
    await send("Only mine");
    expect(JSON.stringify({ ...sessionStorage })).toContain("Only mine");
    await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
    clearSetupStorage();
    await settle();
    expect(JSON.stringify({ ...sessionStorage })).not.toContain("Only mine");
  });
});

describe("a first message", () => {
  it("leaves no second field open while it has no answer", async () => {
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost"];
    await send("Hello Ana");
    expect(outgoing()).toEqual(["You: Hello Ana"]);
    expect(field()).toBeNull();
  });

  it("goes along, with its key, when the other person has written first", async () => {
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost"];
    await send("Hello Ana");
    await write(server.world, server.ana, server.bo, "Hi Bo");
    await again();
    await follow();
    expect(messages()).toEqual(["Ana: Hi Bo", "You: Hello Ana"]);
    expect(outgoing()).toEqual([]);
    expect(new Set(keysSent()).size).toBe(1);
  });

  it("goes along as a draft too, and what is typed until the next page is there", async () => {
    await server.world.follow(server.ana, server.bo);
    await open(`with=${server.ana.memberId}`);
    await type("Hello A");
    await write(server.world, server.ana, server.bo, "Hi Bo");
    await again();
    await type("Hello Ana");
    await follow();
    await press("Say yes");
    expect(field()?.value).toBe("Hello Ana");
    await cleanup();
    await open(`with=${server.ana.memberId}`);
    expect(field()?.value ?? "").toBe("");
  });

  it("asks before it sends one again that was left without an answer: the profile may be another one since", async () => {
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost"];
    await send("Hello Ana");
    await cleanup();
    await server.world.close(server.bo.accountId);
    await server.world.join({ accountId: server.bo.accountId, displayName: "Somebody new" });
    await open(`with=${server.ana.memberId}`);
    expect(await requestsOfAna()).toEqual([]);
    expect(alertText()).toBe("We didn’t get an answer to this, so it may have arrived already.");
    await press("Send again");
    expect(await requestsOfAna()).toEqual(["Hello Ana"]);
  });

  it("is not sent by itself after the profile was closed", async () => {
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost"];
    await send("Hello Ana");
    await server.world.close(server.bo.accountId);
    await act(async () => window.dispatchEvent(new Event("online")));
    await settle();
    await server.world.join({ accountId: server.bo.accountId, displayName: "Somebody new" });
    await act(async () => window.dispatchEvent(new Event("online")));
    await again();
    expect(await requestsOfAna()).toEqual([]);
    expect(alertText()).toContain("Your profile was closed before we got an answer");
  });

  it("keeps its words on the page when that person can't be written to any more", async () => {
    const page = await open(`with=${server.ana.memberId}`);
    await server.world.block(server.ana, server.bo);
    await send("Hello Ana");
    expect(page.textContent).toContain("You can’t write to this person.");
    expect(outgoing()).toEqual(["You: Hello Ana"]);
    expect(buttons()).toEqual(["Throw it away"]);
  });

  it("can't be written again when a moderator took it away", async () => {
    const { chatId, messageId } = await write(server.world, server.bo, server.ana, "Hello");
    await server.world.hide(messageId);
    await open(`id=${chatId}`);
    expect(messages()).toEqual([""]);
    expect(field()).toBeNull();
  });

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
  });
});
