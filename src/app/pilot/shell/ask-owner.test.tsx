import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chatServer, jsonResponse, scopeOf } from "@/components/pilot-assistant/chat-fetch.test-helper";
import { PROPOSAL, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { AccountScreen } from "../account/account-screen";
import { WorkspaceNavigation } from "../workspace-navigation";

const route = vi.hoisted(() => ({ pathname: "/pilot/today" }));
vi.mock("next/navigation", () => ({ usePathname: () => route.pathname, useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

const { businessId, venueId } = scopeOf();
const venue = { kind: "business", tenantId: businessId, tenantName: "Example Group", venueId, venueName: "Cellar Bar North",
  capabilities: { receive: true, correct: true, service: true, count: true, collection: false } };
const FIRST = "a0000000-0000-4000-8000-000000000001", SECOND = "a0000000-0000-4000-8000-000000000002";
const person = (accountId: string) => () => Response.json({ accountId, email: "someone@example.test" });
const refused = () => new Response(null, { status: 503 });
/** An account read that waits until the test answers it. */
function held() {
  let done!: (response: Response) => void;
  return { answer: () => new Promise<Response>((resolve) => { done = resolve; }), reply: (response: Response) => act(async () => done(response)) };
}

let account: () => Response | Promise<Response>;
let container: HTMLElement;
let root: Root;

const show = (pathname: string) => act(async () => {
  route.pathname = pathname;
  root.render(<><WorkspaceNavigation />{pathname === "/pilot/account" ? <AccountScreen /> : null}</>);
});
const press = (name: string) => act(async () => {
  [...container.querySelectorAll("button")].find((item) => item.getAttribute("aria-label") === name || item.textContent?.trim() === name)!.click();
});
const drawer = () => container.querySelector<HTMLElement>('[data-testid="global-ask-drawer"]');
const box = () => drawer()!.querySelector<HTMLInputElement>('input[placeholder^="Ask about"]')!;
const type = (text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box(), text);
  box().dispatchEvent(new Event("input", { bubbles: true }));
});
const cameBack = () => act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.dispatchEvent(new Event("terroir:session-changed"));
  account = refused;
  const server = chatServer();
  server.turn.mockImplementation(() => jsonResponse({ scope: scopeOf(), conversation: { id: "c0000000-0000-0000-0000-000000000001", turn: 1 }, message: "Here’s a delivery to check.",
    result: { kind: "proposal", text: "Here’s a delivery to check.", proposal: proposalView({ id: PROPOSAL, status: "pending" }) } }));
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/pilot/account") return account();
    return url === "/api/pilot/workspaces" ? Response.json({ contexts: [venue] }) : server.fetch(url, init);
  });
  container = document.createElement("div"); document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe("whose Ask Terroir this is", () => {
  it("starts over when the page first learns who is here after it was used", async () => {
    await show("/pilot/today");
    await press("Ask Terroir");
    await type("Receive six bottles."); await press("Ask");
    expect(drawer()!.querySelector("[data-proposal-id]")).not.toBeNull();
    await type("And four more.");
    await press("Close Ask Terroir");
    // Someone else signed in through another window, and this page was told nothing.
    account = person(SECOND);
    await show("/pilot/account");
    await press("Ask Terroir");
    expect(box().value).toBe("");
    expect(drawer()!.querySelectorAll("[data-turn], [data-proposal-id]")).toHaveLength(0);
    expect(drawer()!.textContent).not.toContain("six bottles");
  });

  it("stays open with its words when the check that was already running is only slow", async () => {
    const slow = held(); account = slow.answer;
    await show("/pilot/today");
    await press("Ask Terroir"); await type("Receive six bottles.");
    await slow.reply(person(FIRST)());
    expect(drawer()!.hidden).toBe(false); expect(box().value).toBe("Receive six bottles.");
    account = person(FIRST);
    await show("/pilot/account");
    expect(box().value).toBe("Receive six bottles.");
  });

  it("keeps words typed after a return to the tab while the same person is checked again", async () => {
    account = person(FIRST);
    await show("/pilot/today");
    const slow = held(); account = slow.answer;
    await cameBack();
    await press("Ask Terroir"); await type("Receive six bottles.");
    await slow.reply(person(FIRST)());
    expect(drawer()!.hidden).toBe(false); expect(box().value).toBe("Receive six bottles.");
  });
});

describe("an account answer that a newer check overtook", () => {
  const email = () => container.querySelector('[data-testid="signed-in-email"]')!.textContent;

  it.each([["the person before", person(FIRST)], ["a failure", refused], ["an ended sign-in", () => new Response(null, { status: 401 })]])("changes nothing on another screen when it is %s", async (_, late) => {
    const changes = vi.fn(); window.addEventListener("terroir:session-changed", changes);
    const menu = held(); account = menu.answer;
    await show("/pilot/today");
    account = person(SECOND);
    await show("/pilot/account");
    await menu.reply(late());
    window.removeEventListener("terroir:session-changed", changes);
    expect(changes).not.toHaveBeenCalled();
    // The menu asked again, and shows who is here now.
    expect(email()).toBe("someone@example.test");
  });
});
