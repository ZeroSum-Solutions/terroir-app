/** What the tests of a chat share. The mocks stand here too, so a test imports the page from here. */
import { act, useEffect, useState } from "react";
import { afterEach, beforeEach, vi } from "vitest";

import { INBOX_REFUSALS } from "@/domains/pilot/inbox/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { button, pretendInbox, settle, typeInto, type PretendInbox } from "../inbox-test-helpers";
import { MyInbox } from "../my-inbox";
import { ChatScreen } from "./open-chat";

const route = vi.hoisted(() => ({ query: "", replace: vi.fn() }));
const navigation = vi.hoisted(() => ({ replace: (href: string) => route.replace(href) }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(route.query), useRouter: () => navigation }));
/** The picker has its own tests. This one says that one photo is ready, on its way, or gone. */
const picker = vi.hoisted(() => ({ change: (_: { photos: { mediaId: string; description: null }[]; shown: string[] } | null) => {} }));
vi.mock("../../media/photo-picker", () => ({ PhotoPicker: ({ onChange }: { onChange: typeof picker.change }) => { picker.change = onChange; return <p>Picker</p>; } }));

export { picker, route };

export let server: PretendInbox;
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

export async function open(query: string) {
  route.query = query;
  const page = await mount(<ChatScreen />);
  await settle();
  return page;
}
/** The same, with the clock in the test's hands once it is there. */
export async function openWithClock(query: string) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  route.query = query;
  await mount(<ChatScreen />);
  await wait(100);
  return wait;
}
/** What is said to somebody who can't see the page. */
export const said = () => [...document.querySelectorAll('[role="status"].sr-only')].map((one) => one.textContent).join("");
export const press = async (name: string) => { await click(button(name)); await settle(); };
/** A press by the keyboard. */
export const use = async (name: string) => { button(name).focus(); await press(name); };
/** What a browser does to a button that is busy: the focus goes, and the page hears of it. */
export const loseBusy = () => act(() => {
  const one = document.activeElement as HTMLButtonElement;
  if (!one.matches("button:disabled")) throw new Error("The focus is on nothing that is busy");
  Object.defineProperty(one, "disabled", { value: false, configurable: true });
  one.blur();
  Reflect.deleteProperty(one, "disabled");
});
export const field = () => document.querySelector("textarea");
export const type = (words: string) => typeInto(field(), words);
export const send = async (words: string) => { await type(words); await press("Send"); };
export const wordsOf = (selector: string) => [...document.querySelectorAll(selector)].map((one) => one.querySelector("[class*=bubble]")?.textContent ?? "");
export const messages = () => wordsOf("[data-message]");
export const outgoing = () => wordsOf("[data-outgoing]");
export const keysSent = () => server.sent.filter(({ command }) => command.kind === "send").map(({ operationKey }) => operationKey);
/** What the keyboard stands on: a message on its way by its key, one that has arrived or a heading by its words. */
export function focused(): string | null {
  const one = document.activeElement;
  if (one === null || one === document.body) return null;
  return one.getAttribute("data-outgoing") ?? (one.querySelector("[class*=bubble]") ?? one).textContent;
}
/** The key of the first message on its way. */
export const onItsWay = () => document.querySelector("[data-outgoing]")?.getAttribute("data-outgoing") ?? "none is on its way";
/** What Ana has in the chat. */
export async function atAna(chatId: string) {
  const answer = await server.world.reader(server.ana.accountId).read({ view: "chat", id: chatId });
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.value.messages.map((message) => (message.state === "shown" ? message.text : message.state));
}
export const talk = () => server.world.openChat(server.ana, server.bo);
export const again = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
export const buttons = () => [...document.querySelectorAll("button:not(.shell-skip)")].map((one) => one.textContent);
export const goesOut = () => window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", { cancelable: true, detail: { destination: "sign-out" } }));
/** A press as a finger gives it, right after the page has moved. */
export const tap = async (words: string) => {
  await act(async () => { button(words).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); });
  await settle();
};
/** An answer that comes when the test says so. */
export function late(answer: Awaited<PretendInbox["next"][number]> = null) {
  let arrive = () => {};
  const promise = new Promise<typeof answer>((done) => { arrive = () => done(answer); });
  return { promise, arrive: async () => { arrive(); await settle(); } };
}
export const online = async () => { await act(async () => window.dispatchEvent(new Event("online"))); await settle(); };
export const refusal = (code: keyof typeof INBOX_REFUSALS) => Response.json({ code, message: "From the server." }, { status: INBOX_REFUSALS[code].status });
/** The page with another address in place of the one before, as the way back in a browser leaves it. */
export async function openTab() {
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
export async function follows(words: string, held: MouseEventInit = {}): Promise<void> {
  const link = [...document.querySelectorAll("a")].find((one) => one.textContent === words)!;
  link.addEventListener("click", (event) => event.preventDefault());
  await act(async () => { link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...held })); });
  if (held.ctrlKey) return settle();
  await cleanup();
  await open(link.getAttribute("href")!.split("?")[1]);
}
export const openList = (view: "chats" | "requests" | "received" = "chats") => openAt(view === "chats" ? "" : `view=${view}`);
/** The inbox, by what its address asks for. */
export async function openAt(query: string) {
  route.query = query;
  const page = await mount(<MyInbox />);
  await settle();
  return page;
}
export const page = () => document.body.textContent;
/** One photo that is ready, in the form. */
export async function addPhoto() {
  const mediaId = await server.world.addPhoto(server.bo.accountId);
  await press("Photos");
  await act(async () => picker.change({ photos: [{ mediaId, description: null }], shown: [] }));
  return mediaId;
}
/** Every chat as Ana sees it, with how it stands. */
export async function chatsOfAna() {
  const all: string[] = [];
  for (const view of ["requests", "chats"] as const) {
    const answer = await server.world.reader(server.ana.accountId).read({ view });
    if (!answer.ok) throw new Error(answer.refusal);
    for (const { chatId, state } of answer.value.rows) all.push(`${state}: ${(await atAna(chatId)).join(", ")}`);
  }
  return all;
}
/** Goes where the page has just sent the person. */
export async function follow() {
  const [href] = route.replace.mock.calls.at(-1)!;
  await cleanup();
  return open(href.split("?")[1]);
}
/** What Bo wrote to Ana and Ana can see, over all their chats. */
export async function requestsOfAna() {
  const answer = await server.world.reader(server.ana.accountId).read({ view: "requests" });
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.value.rows.map(({ last }) => (last?.state === "shown" ? last.text : last?.state));
}
