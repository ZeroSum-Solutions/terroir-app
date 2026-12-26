import { act, useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { INBOX_REFUSALS, MESSAGE_MAX } from "@/domains/pilot/inbox/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { clearSetupStorage } from "../../setup/setup-api";
import { alertText, button, pretendInbox, run, settle, typeInto, write, type PretendInbox } from "../inbox-test-helpers";
import { MyInbox } from "../my-inbox";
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
const type = (words: string) => typeInto(field(), words);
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
/** The page with another address in place of the one before, as the way back in a browser leaves it. */
async function openTab() {
  let draw = () => {};
  function Tab() {
    const [, setCount] = useState(0);
    useEffect(() => { draw = () => setCount((count) => count + 1); }, []);
    return <ChatScreen />;
  }
  await mount(<Tab />);
  return async (query: string) => {
    route.query = query;
    await act(async () => draw());
    await settle();
  };
}
/** Follows a link by its words. With Ctrl held, another tab goes there and this one stays. */
async function follows(words: string, held: MouseEventInit = {}): Promise<void> {
  const link = [...document.querySelectorAll("a")].find((one) => one.textContent === words)!;
  link.addEventListener("click", (event) => event.preventDefault());
  await act(async () => { link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...held })); });
  if (held.ctrlKey) return settle();
  await cleanup();
  await open(link.getAttribute("href")!.split("?")[1]);
}
async function openList() {
  route.query = "";
  const page = await mount(<MyInbox />);
  await settle();
  return page;
}
const page = () => document.body.textContent;
/** One photo that is ready, in the form. */
async function addPhoto() {
  const mediaId = await server.world.addPhoto(server.bo.accountId);
  await press("Photos");
  await act(async () => picker.change({ photos: [{ mediaId, description: null }], shown: [] }));
  return mediaId;
}
/** Every chat as Ana sees it, with how it stands. */
async function chatsOfAna() {
  const all: string[] = [];
  for (const view of ["requests", "chats"] as const) {
    const answer = await server.world.reader(server.ana.accountId).read({ view });
    if (!answer.ok) throw new Error(answer.refusal);
    for (const { chatId, state } of answer.value.rows) all.push(`${state}: ${(await atAna(chatId)).join(", ")}`);
  }
  return all;
}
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

  it.each([
    ["an answer to another message", async () => Response.json(await write(server.world, await server.world.join(), server.ana, "Another"))],
    ["a word from something in front of the server", async () => new Response("Sign in", { status: 401 })],
  ])("takes %s for no answer, and sends the same one again", async (_what, answer) => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = [await answer()];
    await send("Hello");
    expect(outgoing()).toEqual(["You: Hello"]);
    expect(buttons()).not.toContain("Send again");
    await press("Try now");
    expect([await atAna(chatId), new Set(keysSent()).size]).toEqual([["Hello"], 1]);
  });

  it("stops trying when the person has had enough, and then asks what to do with it", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["saved but lost", "lost"];
    await send("One");
    await send("Two");
    let arrive = () => {};
    server.next = [new Promise((done) => { arrive = () => done(null); })];
    await press("Try now");
    await press("Stop trying");
    expect(alertText()).toBe("We didn’t get an answer to this, so it may have arrived already.");
    await act(async () => window.dispatchEvent(new Event("online")));
    await settle();
    expect(outgoing()).toEqual(["You: One", "You: Two"]);
    // The last try is answered after all, and there is nothing to ask any more, also before the chat shows it.
    server.nextRead = [new Response("<html>", { status: 502 }), new Response("<html>", { status: 502 })];
    arrive();
    await settle();
    expect(buttons()).not.toContain("Throw it away");
    await again();
    expect([await atAna(chatId), messages(), outgoing(), alertText()]).toEqual([["One", "Two"], ["You: One", "You: Two"], [], null]);
  });

  it("lets the next one go when the one that got no answer is thrown away", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["lost", "lost"];
    await send("One");
    await send("Two");
    await press("Stop trying");
    await press("Throw it away");
    expect([await atAna(chatId), outgoing()]).toEqual([["Two"], []]);
  });

  it.each(["id", "with"])("holds the way out of the account while something would be lost with it, and no link (%s)", async (by) => {
    await open(by === "id" ? `id=${await talk()}` : `with=${server.ana.memberId}`);
    const goes = (destination: string) => window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", { cancelable: true, detail: { destination } }));
    expect(goes("sign-out")).toBe(true);
    await type("A long half-written message");
    expect([goes("sign-out"), goes("/pilot")]).toEqual([false, true]);
    server.next = ["lost", "lost", "lost"];
    await press("Send");
    expect(goes("sign-out")).toBe(false);
    await cleanup();
    await openList();
    expect(goes("sign-out")).toBe(false);
    await follows("Open that chat");
    if (by === "id") await press("Stop trying");
    expect(goes("sign-out")).toBe(false);
    await press("Throw it away");
    expect(goes("sign-out")).toBe(true);
  });

  it("gives the words of a refused message back to the field", async () => {
    await open(`id=${await talk()}`);
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await send("One");
    await type("and more");
    await press("Change it");
    expect([outgoing(), field()?.value]).toEqual([[], "One\nand more"]);
  });

  it("takes those behind it back too, so that nothing arrives before it", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["lost", "lost", "lost", refusal("SAFETY_SLOW_DOWN")];
    await send("One");
    await send("Two");
    await addPhoto();
    await send("Three");
    await press("Try now");
    expect(page()).toContain("If you change it, the messages behind it come back to the field too. Add their photos again.");
    await press("Change it");
    expect([await atAna(chatId), outgoing(), field()?.value]).toEqual([[], [], "One\nTwo\nThree"]);
    await press("Send");
    expect(await atAna(chatId)).toEqual(["One\nTwo\nThree"]);
  });

  it("offers no second try with a photo that is gone", async () => {
    await open(`id=${await talk()}`);
    await server.world.removePhoto(await addPhoto());
    await press("Send");
    expect(alertText()).toBe(INBOX_REFUSALS.MEDIA_NOT_FOUND.message);
    expect(buttons().filter((words) => words !== "Leave chat" && words !== "Block or mute")).toEqual(["Throw it away", "Photos", "Send"]);
  });

  it("keeps the words on the page when the chat has ended, and takes them along to the next one", async () => {
    const chatId = await talk();
    const screen = await open(`id=${chatId}`);
    server.next = ["lost", "lost"];
    await send("One");
    await send("Two");
    await run(server.world, server.ana, { kind: "leave", chatId });
    await press("Try now");
    expect(alertText()).toBe(INBOX_REFUSALS.INBOX_CLOSED.message);
    expect(outgoing()).toEqual(["You: One", "You: Two"]);
    expect(screen.querySelector("form")).toBeNull();
    // There is nowhere to change it, and no use in sending it again.
    expect(buttons()).not.toContain("Change it");
    expect(buttons()).not.toContain("Send again");
    await follows("Write to them again");
    expect(field()?.value).toBe("One\nTwo");
    await cleanup();
    await open(`id=${chatId}`);
    expect(outgoing()).toEqual([]);
  });

  it("takes the words of a message with a photo along to the next chat, and says that the photo stays behind", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    await addPhoto();
    await run(server.world, server.ana, { kind: "leave", chatId });
    await send("This one");
    expect(page()).toContain("If you write to them again, its words go along without the photos.");
    await follows("Write to them again");
    expect(field()?.value).toBe("This one");
  });

  it("keeps the words on this page when the way to the next chat is opened in another tab", async () => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    await type("I wanted to say");
    await run(server.world, server.ana, { kind: "leave", chatId });
    await again();
    await follows("Write to them again", { ctrlKey: true });
    expect(page()).toContain("I wanted to say");
  });

  it.each(["the other person has blocked them", "their profile was closed, and they have joined again"])("shows what waits in a chat that is gone, until it is thrown away: %s", async (why) => {
    const chatId = await talk();
    await open(`id=${chatId}`);
    server.next = ["lost", "lost"];
    await send("Words I want back");
    await type("and a draft");
    if (why.startsWith("their")) {
      await server.world.close(server.bo.accountId);
      await act(async () => window.dispatchEvent(new Event("online")));
      await settle();
      await server.world.join({ accountId: server.bo.accountId, displayName: "Somebody new" });
    } else await server.world.block(server.ana, server.bo);
    await cleanup();
    await openList();
    await follows("Open that chat");
    expect(page()).toContain("We can’t find that chat");
    expect([outgoing(), buttons()]).toEqual([["You: Words I want back"], ["Throw it away", "Throw it away"]]);
    expect(page()).toContain("and a draft");
    await press("Throw it away");
    await press("Throw it away");
    await cleanup();
    expect((await openList()).textContent).not.toContain("Open that chat");
    expect(JSON.stringify({ ...sessionStorage })).not.toContain("draft");
  });

  it("goes with a chat that the person leaves, who is told so first", async () => {
    await open(`id=${await talk()}`);
    await press("Leave chat");
    expect(page()).not.toContain("didn’t send");
    await press("Not now");
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await send("Never mind then");
    await press("Leave chat");
    expect(page()).toContain("What you wrote here and didn’t send goes with it.");
    await press("Leave chat");
    await cleanup();
    expect((await openList()).textContent).not.toContain("Open that chat");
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
    expect(Object.values({ ...sessionStorage }).join().split("Hello Ana")).toHaveLength(2);
  });

  it("can be sent again from the request that the other person has sent since", async () => {
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost", "lost", refusal("SAFETY_SLOW_DOWN")];
    await send("Hello Ana");
    const { chatId } = await write(server.world, server.ana, server.bo, "Hi Bo");
    await again();
    await follow();
    await press("Try now");
    await press("Send again");
    expect(await atAna(chatId)).toEqual(["Hi Bo", "Hello Ana"]);
  });

  it.each([true, false])("stands there once when it had arrived and only its answer was lost (Ana follows: %s)", async (isFollowed) => {
    if (isFollowed) await server.world.follow(server.ana, server.bo);
    await open(`with=${server.ana.memberId}`);
    server.next = ["saved but lost"];
    await send("Hello Ana");
    await cleanup();
    await open(`with=${server.ana.memberId}`);
    await follow();
    expect([messages(), outgoing(), alertText()]).toEqual([["You: Hello Ana"], [], null]);
    expect(await chatsOfAna()).toEqual([`${isFollowed ? "open" : "request"}: Hello Ana`]);
  });

  it("asks about it in a chat that doesn't show whether it arrived", async () => {
    await server.world.follow(server.ana, server.bo);
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost"];
    await send("Hello Ana");
    await cleanup();
    await write(server.world, server.ana, server.bo, "Hi Bo");
    await run(server.world, server.bo, { kind: "send", to: { kind: "member", memberId: server.ana.memberId }, text: "From my phone", wine: null, photos: [] });
    await open(`with=${server.ana.memberId}`);
    await follow();
    expect([messages(), outgoing()]).toEqual([["Ana: Hi Bo", "You: From my phone"], ["You: Hello Ana"]]);
    expect(alertText()).toBe("We didn’t get an answer to this, so it may have arrived already.");
  });

  it.each([true, false])("is not sent by itself from its chat under a new profile (Ana follows: %s)", async (isFollowed) => {
    if (isFollowed) await server.world.follow(server.ana, server.bo);
    await open(`with=${server.ana.memberId}`);
    server.next = ["saved but lost", "lost", "lost", "lost"];
    await send("Hello Ana");
    await again();
    await follow();
    const chat = route.query;
    expect(chat).toMatch(/^id=/);
    await cleanup();
    await server.world.close(server.bo.accountId);
    await server.world.join({ accountId: server.bo.accountId, displayName: "Somebody new" });
    server.next = [];
    const before = await chatsOfAna();
    await open(chat);
    expect(await chatsOfAna()).toEqual(before);
    expect([outgoing(), buttons()]).toEqual([["You: Hello Ana"], ["Throw it away"]]);
  });

  it("is not sent any more after a no to that person", async () => {
    await open(`with=${server.ana.memberId}`);
    server.next = ["lost", "lost"];
    await send("Hello Ana");
    await write(server.world, server.ana, server.bo, "Hi Bo");
    await again();
    await follow();
    await press("Say no");
    expect(page()).toContain("What you wrote to them and didn’t send goes with it.");
    await press("Say no");
    const chat = route.query;
    await cleanup();
    expect((await openList()).textContent).not.toContain("Open that chat");
    await cleanup();
    await open(chat);
    await act(async () => window.dispatchEvent(new Event("online")));
    await settle();
    expect(await chatsOfAna()).toEqual(["waiting: Hi Bo"]);
  });

  it("can be changed without its photo when that person stopped following, and says so", async () => {
    await server.world.follow(server.ana, server.bo);
    await open(`with=${server.ana.memberId}`);
    await addPhoto();
    await server.world.follow(server.ana, server.bo, false);
    await send("Look");
    expect(alertText()).toBe(INBOX_REFUSALS.INBOX_PHOTOS_LATER.message);
    expect(page()).toContain("If you change it, it goes without its photos.");
    expect(buttons()).toEqual(["Change it", "Throw it away"]);
    await press("Change it");
    expect(field()?.value).toBe("Look");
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
    expect(page.textContent).not.toMatch(/this goes as a request/i);
    await addPhoto();
    server.next = [refusal("SAFETY_SLOW_DOWN")];
    await send("Look");
    expect(page.textContent).toContain("If you change it, add its photos again.");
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
    server.next = ["lost"];
    await send("Hello");
    // One message until they answer, also while this one has no answer yet, or is there and not read.
    expect([outgoing(), field()]).toEqual([["You: Hello"], null]);
    server.nextRead = [new Response("<html>", { status: 502 })];
    await press("Try now");
    expect([outgoing(), field()]).toEqual([["You: Hello"], null]);
    await again();
    expect(await atAna(chatId)).toEqual(["removed", "Hello"]);
    expect([messages().at(-1), field()]).toEqual(["You: Hello", null]);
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

describe("the way back from the inbox", () => {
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
