/** What the tests of a chat share. The mocks stand here too, so a test imports the page from here. */
import { act } from "react";
import { afterEach, beforeEach, vi } from "vitest";

import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { button, pretendInbox, settle, type PretendInbox } from "../inbox-test-helpers";
import { ChatScreen } from "./open-chat";

const route = vi.hoisted(() => ({ query: "", replace: vi.fn() }));
const navigation = vi.hoisted(() => ({ replace: (href: string) => route.replace(href) }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(route.query), useRouter: () => navigation }));

export { route };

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
/** What the keyboard stands on: a message or a heading, by its words. */
export function focused(): string | null {
  const one = document.activeElement;
  if (one === null || one === document.body) return null;
  return (one.querySelector("[class*=bubble]") ?? one).textContent;
}
export const talk = () => server.world.openChat(server.ana, server.bo);
export const again = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
export const buttons = () => [...document.querySelectorAll("button:not(.shell-skip)")].map((one) => one.textContent);
/** An answer that comes when the test says so. */
export function late(answer: Awaited<PretendInbox["next"][number]> = null) {
  let arrive = () => {};
  const promise = new Promise<typeof answer>((done) => { arrive = () => done(answer); });
  return { promise, arrive: async () => { arrive(); await settle(); } };
}
export const page = () => document.body.textContent;
