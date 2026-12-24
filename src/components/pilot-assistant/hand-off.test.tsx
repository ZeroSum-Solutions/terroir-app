import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement, useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { PROPOSAL, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { answerJson, jsonResponse } from "./chat-fetch.test-helper";
import { CHAT, never, openSheet } from "./sheet-harness.test-helper";
import { useDrafts } from "./use-drafts";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

const SERVICE = "/pilot/service?businessId=b&venueId=v";
let sheet: ReturnType<typeof openSheet>;
const closed = vi.fn<(open: boolean) => void>();
const navigation = vi.fn<(event: Event) => void>();
const link = (text: string) => [...sheet.container.querySelectorAll("a")].find((item) => item.textContent === text);
const service = () => link("Pour, open or close on Service")!;
const alert = () => sheet.container.querySelector('[role="alert"]')?.textContent;
const mark = () => sheet.container.querySelector("header [data-brand-mark]")!.getAttribute("data-brand-mark");
async function follow(target: Element, init: MouseEventInit = {}) {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, ...init });
  // Runs after React's own handler, and keeps the test page where it is.
  let kept = false;
  const last = (item: Event) => { kept = item.defaultPrevented; item.preventDefault(); };
  window.addEventListener("click", last, { once: true });
  await act(async () => { target.dispatchEvent(event); });
  window.removeEventListener("click", last);
  return kept ? "stayed" : "went";
}

beforeEach(async () => {
  sheet = openSheet();
  closed.mockReset(); navigation.mockReset();
  window.addEventListener("terroir:workspace-navigation", navigation);
  await sheet.render({ serviceHref: SERVICE, onOpenChange: closed });
});
afterEach(() => { window.removeEventListener("terroir:workspace-navigation", navigation); sheet.end(); });

it("goes to Service at once when nothing would be lost", async () => {
  expect(await follow(service())).toBe("went");
  expect(navigation).toHaveBeenCalledOnce();
  expect(closed).toHaveBeenCalledExactlyOnceWith(false);
});

it("stays with a question that isn't sent, says so, and goes when asked again", async () => {
  await sheet.type("Where is the Reserve?");
  expect(await follow(service())).toBe("stayed");
  expect(navigation).not.toHaveBeenCalled();
  expect(closed).not.toHaveBeenCalled();
  expect(alert()).toBe("You typed a question that isn’t sent, and leaving could lose it.");
  expect(sheet.input().value).toBe("Where is the Reserve?");
  expect(await follow(link("Go to Service anyway")!)).toBe("went");
  expect(closed).toHaveBeenCalledExactlyOnceWith(false);
});

it("counts words kept in another chat, and says nothing more once they are gone", async () => {
  sheet.answers();
  await sheet.ask("First question");
  await sheet.type("Half a thought");
  await sheet.click("New chat");
  expect(sheet.input().value).toBe("");
  expect(await follow(service())).toBe("stayed");
  await sheet.openPast(CHAT);
  expect(sheet.input().value).toBe("Half a thought");
  await sheet.type("");
  expect(alert()).toBeUndefined();
  expect(await follow(service())).toBe("went");
});

it("counts a note typed on a proposal and a decision on its way, and nothing once they are gone", async () => {
  sheet.server.turn.mockImplementation((body) => jsonResponse({ ...answerJson(CHAT, body.turn as number, "Prepared."),
    result: { kind: "proposal", text: "Prepared.", proposal: proposalView({ id: PROPOSAL, status: "pending" }) } }));
  await sheet.ask("Receive two bottles");
  const note = () => sheet.container.querySelector<HTMLInputElement>('input[placeholder="Why reject it?"]')!;
  const write = (text: string) => act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(note(), text); note().dispatchEvent(new Event("input", { bubbles: true })); });
  await write("Wrong vintage");
  expect(await follow(service())).toBe("stayed");
  expect(alert()).toBe("You typed a note that isn’t sent, and leaving could lose it.");
  await write("");
  expect(alert()).toBeUndefined();
  const real = sheet.server.fetch;
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => url.includes("/proposals/") ? never() : real(url, init));
  await sheet.click("Reject");
  expect(await follow(service())).toBe("stayed");
  expect(alert()).toBe("Your decision is still being saved, and leaving could hide how it ended.");
});

it("doesn't count words that were sent from a chat no longer on screen", async () => {
  let drafts!: ReturnType<typeof useDrafts>;
  function Probe() { const now = useDrafts(); useEffect(() => { drafts = now; }); return null; }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  await act(async () => drafts.setDraft("Half a thought"));
  await act(async () => drafts.move("a", "b"));
  expect(drafts.unsent).toBe(true);
  await act(async () => drafts.clear("b", [{ chat: "a", words: "Half a thought" }]));
  expect(drafts.unsent).toBe(false);
  await act(async () => root.unmount());
});

it("says inside the sheet when the page behind refuses to be left", async () => {
  navigation.mockImplementation((event) => event.preventDefault());
  expect(await follow(service())).toBe("stayed");
  expect(closed).not.toHaveBeenCalled();
  expect(alert()).toBe("Service didn’t open because the page behind isn’t finished. Close Ask to see it.");
  // Said about that try only: it isn't there when the sheet is opened again.
  await sheet.render({ visible: false });
  await sheet.render({ visible: true });
  expect(alert()).toBeUndefined();
});

it.each([{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }])("leaves a click with %o to the browser", async (init) => {
  await sheet.type("Where is the Reserve?");
  expect(await follow(service(), init)).toBe("went");
  expect(navigation).not.toHaveBeenCalled();
  expect(closed).not.toHaveBeenCalled();
  expect(alert()).toBeUndefined();
});

it("keeps the link after an answer, and not while a question is on its way", async () => {
  sheet.answers();
  await sheet.ask("How do I pour?");
  expect(service()).toBeDefined();
  sheet.server.turn.mockImplementationOnce(never);
  await sheet.ask("And close?");
  expect(service()).toBeUndefined();
});

it("offers no link where the venue has no service, and says who changes stock", async () => {
  await sheet.render({ serviceHref: undefined });
  expect(service()).toBeUndefined();
  expect(sheet.text()).toContain("Stock only changes after someone confirms.");
});

it("shows the message box before New chat moves focus to it from Past chats", async () => {
  sheet.answers();
  await sheet.ask("First question");
  await sheet.click("Past chats");
  const input = sheet.input();
  expect(input.closest("[hidden]")).not.toBeNull();
  let hidden: boolean | undefined;
  vi.spyOn(input, "focus").mockImplementation(() => { hidden = input.closest("[hidden]") !== null; });
  await act(async () => { sheet.button("New chat")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 })); });
  expect(hidden).toBe(false);
});

it("settles the mark once for an answer that arrives, never for a chat read back or a sheet opened again", async () => {
  sheet.answers();
  await sheet.ask("First question");
  expect(mark()).toBe("done");
  await act(async () => { sheet.container.querySelector("header [data-brand-mark] span")!.dispatchEvent(new Event("animationend", { bubbles: true })); });
  expect(mark()).toBe("still");
  await sheet.ask("Second question");
  expect(mark()).toBe("done");
  await sheet.render({ visible: false });
  await sheet.render({ visible: true });
  expect(mark()).toBe("still");
  await sheet.ask("Third question");
  await sheet.click("Reload chat");
  expect(mark()).toBe("still");
});

it("doesn't settle the mark for a question that failed", async () => {
  sheet.loseAnswer({}, 503);
  await sheet.ask("First question");
  expect(mark()).toBe("still");
});

it("keeps the message box in reach on a short phone, and every press still without motion", () => {
  const css = readFileSync(join(__dirname, "pilot-assistant.module.css"), "utf8");
  expect(css).toMatch(/\.sheet \{[^}]*overflow: hidden auto/u);
  expect(css).toMatch(/\.reasonInput \{[^}]*border: 1px solid var\(--t-edge\)/u);
  expect(css).toMatch(/\.primaryActionBtn:hover:not\(:disabled\)[^{]*\{\s*background: var\(--t-primary-hover\)/u);
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  for (const [, selectors] of css.matchAll(/([^{}]+)\{[^{}]*transform: (?:scale|translate)/gu))
    for (const selector of selectors.replace(/\/\*.*?\*\//gu, "").split(",")) expect(reduced).toContain(selector.trim());
});
