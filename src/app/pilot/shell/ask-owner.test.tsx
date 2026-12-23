import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chatServer, jsonResponse, scopeOf } from "@/components/pilot-assistant/chat-fetch.test-helper";
import { PROPOSAL, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { pauseReads, READ_LIMIT_MS } from "@/lib/pilot/read-fetch";
import { AccountScreen } from "../account/account-screen";
import { WorkspaceNavigation } from "../workspace-navigation";

const route = vi.hoisted(() => ({ pathname: "/pilot/today", query: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => route.pathname, useSearchParams: () => new URLSearchParams(route.query), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

const { businessId, venueId } = scopeOf();
const venue = { kind: "business", tenantId: businessId, tenantName: "Example Group", venueId, venueName: "Cellar Bar North",
  capabilities: { receive: true, correct: true, service: true, count: true, collection: false } };
const other = { ...venue, venueId: "20000000-0000-4000-8000-000000000009", venueName: "Tasting Room South" };
const FIRST = "a0000000-0000-4000-8000-000000000001", SECOND = "a0000000-0000-4000-8000-000000000002";
const person = (accountId: string) => () => Response.json({ accountId, email: accountId === FIRST ? "first@example.test" : "second@example.test" });
const refused = () => new Response(null, { status: 503 }), ended = () => new Response(null, { status: 401 });
const someoneElse = () => Response.json({ code: "ACCOUNT_CHANGED", message: "Someone else is signed in on this device now, so nothing was changed." }, { status: 409 });
/** An account read that waits until the test answers it. */
function held() {
  let done!: (response: Response) => void;
  return { answer: () => new Promise<Response>((resolve) => { done = resolve; }), reply: (response: Response) => act(async () => done(response)) };
}

let venues: typeof venue[];
let server: ReturnType<typeof chatServer>;
/** How many account reads were sent. */
let reads: number;
let account: () => Response | Promise<Response>;
let password: () => Response | Promise<Response>;
let container: HTMLElement;
let root: Root;

const show = (pathname: string) => act(async () => {
  route.pathname = pathname;
  root.render(<><WorkspaceNavigation />{pathname === "/pilot/account" ? <AccountScreen /> : null}</>);
});
const press = (name: string) => act(async () => {
  [...container.querySelectorAll("button")].find((item) => item.getAttribute("aria-label") === name || item.textContent?.trim() === name || item.querySelector("span span")?.textContent === name)!.click();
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
  route.query = ""; venues = [venue]; reads = 0;
  account = refused; password = someoneElse;
  server = chatServer();
  server.turn.mockImplementation(() => jsonResponse({ scope: scopeOf(), conversation: { id: "c0000000-0000-0000-0000-000000000001", turn: 1 }, message: "Here’s a delivery to check.",
    result: { kind: "proposal", text: "Here’s a delivery to check.", proposal: proposalView({ id: PROPOSAL, status: "pending" }) } }));
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/pilot/account") {
      reads += 1;
      // As in a browser, a read that is stopped fails at once.
      const stopped = new Promise<never>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
      return Promise.race([account(), stopped]);
    }
    if (url.startsWith("/api/pilot/session")) return new Response(null, { status: 409 });
    if (url === "/api/pilot/account/password") return password();
    return url === "/api/pilot/workspaces" ? Response.json({ contexts: venues }) : server.fetch(url, init);
  });
  container = document.createElement("div"); document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); sessionStorage.clear(); vi.unstubAllGlobals(); });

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
    // Also through a check that starts after it was opened.
    account = person(FIRST);
    await show("/pilot/account");
    expect(reads).toBe(3);
    expect(drawer()!.hidden).toBe(false); expect(box().value).toBe("Receive six bottles.");
  });

  it("starts over when a sign-out stopped the check that was running, and the one sent after it names someone else", async () => {
    account = held().answer;
    await show("/pilot/today");
    await press("Ask Terroir"); await type("Receive six bottles."); await press("Close Ask Terroir");
    // The sign-out fails, so nothing tells this page that anyone changed.
    let resume!: () => void;
    await act(async () => { resume = pauseReads(); });
    account = person(SECOND);
    await act(async () => resume());
    expect(reads).toBe(2);
    await press("Ask Terroir");
    expect(box().value).toBe("");
  });

  describe("when a conversation is opened while a check is already running", () => {
    /** Types into the drawer that is open, lets the check name the same person, and expects the words to be there still. */
    async function keepsNewWords(slow: ReturnType<typeof held>) {
      await type("Receive six bottles.");
      await slow.reply(person(FIRST)());
      expect(drawer()?.hidden).toBe(false); expect(box().value).toBe("Receive six bottles.");
    }

    it("keeps its words although an empty venue picker was opened and closed before", async () => {
      venues = [venue, other];
      await show("/pilot/today");
      await press("Ask Terroir"); await press("Close Ask Terroir");
      const slow = held(); account = slow.answer;
      await show("/pilot/account");
      await press("Ask Terroir"); await press(venue.venueName);
      await keepsNewWords(slow);
    });

    it("keeps its words although a venue picked on another screen was left behind", async () => {
      venues = [venue, other];
      await show("/pilot/today");
      await press("Ask Terroir"); await press(venue.venueName); await press("Close Ask Terroir");
      const slow = held(); account = slow.answer;
      await show("/pilot/account");
      await press("Ask Terroir"); await press(venue.venueName);
      await keepsNewWords(slow);
    });

    it.each([["another venue", "/pilot/account", `businessId=${businessId}&venueId=${other.venueId}`], ["the tour", "/pilot/tour", ""]])("keeps its words after a visit to %s", async (_, pathname, query) => {
      venues = [venue, other];
      const here = `businessId=${businessId}&venueId=${venueId}`;
      route.query = here;
      await show("/pilot/today");
      await press("Ask Terroir"); await press("Close Ask Terroir");
      const slow = held(); account = slow.answer;
      route.query = query; await show(pathname);
      route.query = here; await show("/pilot/account");
      await press("Ask Terroir");
      await keepsNewWords(slow);
    });

    it("keeps its words although an untouched conversation was opened and closed before", async () => {
      await show("/pilot/today");
      await press("Ask Terroir"); await press("Close Ask Terroir");
      expect(drawer()).toBeNull();
      const slow = held(); account = slow.answer;
      await show("/pilot/account");
      await press("Ask Terroir");
      await keepsNewWords(slow);
    });

    it("keeps its words although a conversation was closed after everything typed in it was removed", async () => {
      await show("/pilot/today");
      await press("Ask Terroir"); await type("How many"); await type(""); await press("Close Ask Terroir");
      const slow = held(); account = slow.answer;
      await show("/pilot/account");
      await press("Ask Terroir");
      await keepsNewWords(slow);
    });

    it("keeps its words after “Change venue” replaced a kept conversation", async () => {
      venues = [venue, other];
      await show("/pilot/account");
      await press("Ask Terroir"); await press(venue.venueName); await type("How many are left?"); await press("Close Ask Terroir");
      const slow = held(); account = slow.answer;
      await press("Try again");
      await press("Ask Terroir");
      expect(box().value).toBe("How many are left?");
      await press("Change venue"); await press(other.venueName);
      await keepsNewWords(slow);
    });

    it.each([["another page", "/pilot/today", "/pilot/account"], ["the page it was picked on", "/pilot/account", "/pilot/account"]])("keeps its words after Back or Forward to %s dropped the venue while it was open", async (_, first, last) => {
      venues = [venue, other];
      await show(first);
      await press("Ask Terroir"); await press(venue.venueName); await type("How many are left?");
      if (first === last) await show("/pilot/today");
      const slow = held(); account = slow.answer;
      await show(last);
      expect(container.querySelector('[data-testid="global-ask-venue-picker"]')).not.toBeNull();
      await press(venue.venueName);
      await keepsNewWords(slow);
    });
  });

  it("starts over when a kept conversation was only reopened while the check was running", async () => {
    venues = [venue, other];
    await show("/pilot/account");
    await press("Ask Terroir"); await press(venue.venueName); await type("How many are left?"); await press("Close Ask Terroir");
    const slow = held(); account = slow.answer;
    await press("Try again"); await press("Ask Terroir");
    await slow.reply(person(SECOND)());
    await press("Ask Terroir"); await press(venue.venueName);
    expect(box().value).toBe("");
  });
});

describe("after the server says that someone else is signed in", () => {
  const changePassword = () => act(async () => {
    for (const [name, words] of [["currentPassword", "old password 1"], ["newPassword", "new password 22"], ["confirmation", "new password 22"]]) container.querySelector<HTMLInputElement>(`input[name="${name}"]`)!.value = words;
    container.querySelector<HTMLInputElement>('input[name="confirmation"]')!.form!.requestSubmit();
  });
  const refusals: [string, () => Promise<void>][] = [
    ["a sign-out", () => press("Sign out on this device")],
    ["a password change", changePassword],
    ["a password change, answered after leaving the page", async () => {
      const late = held(); password = late.answer;
      await changePassword(); await show("/pilot/today"); await late.reply(someoneElse());
    }],
  ];

  it.each(refusals)("keeps no one's words for the next: %s", async (_, refuse) => {
    account = person(FIRST);
    await show("/pilot/account");
    await press("Ask Terroir"); await type("From the first person."); await press("Close Ask Terroir");
    account = refused;
    await refuse();
    // The check that follows fails, and whoever is here now uses Ask.
    await press("Ask Terroir");
    expect(box().value).toBe("");
    await type("From the second person."); await press("Close Ask Terroir");
    // The first person is back, and nothing told this page.
    account = person(FIRST);
    await show("/pilot/today"); await show("/pilot/account");
    await press("Ask Terroir");
    expect(box().value).toBe("");
    // Known again: an ordinary check of the same person takes nothing.
    await type("From the first person again.");
    await show("/pilot/today"); await show("/pilot/account");
    expect(box().value).toBe("From the first person again.");
  });

  it("keeps words typed while the check that follows is only slow", async () => {
    account = person(FIRST);
    await show("/pilot/account");
    const slow = held(); account = slow.answer;
    await press("Sign out on this device");
    await press("Ask Terroir"); await type("Receive six bottles.");
    await slow.reply(person(FIRST)());
    expect(drawer()?.hidden).toBe(false); expect(box().value).toBe("Receive six bottles.");
  });
});

describe("what a closed Ask Terroir keeps", () => {
  beforeEach(() => { account = person(FIRST); });

  it("keeps words that wait in another chat", async () => {
    await show("/pilot/today");
    await press("Ask Terroir"); await type("Receive six bottles."); await press("Ask");
    await type("And four more."); await press("New chat");
    expect(box().value).toBe("");
    await press("Close Ask Terroir");
    expect(drawer()?.hidden).toBe(true); expect(drawer()!.getAttribute("aria-hidden")).toBe("true");
  });

  it("keeps a question that is still being answered, and its answer", async () => {
    let reply!: () => void;
    const { turn } = server, answered = turn.getMockImplementation()!;
    turn.mockImplementation((...args) => new Promise<Response>((resolve) => { reply = () => resolve(answered(...args) as Response); }));
    await show("/pilot/today");
    await press("Ask Terroir"); await type("Receive six bottles."); await press("Ask"); await press("Close Ask Terroir");
    await act(async () => reply());
    await press("Ask Terroir");
    expect(drawer()!.querySelector("[data-proposal-id]")).not.toBeNull();
  });
});

describe("an account answer that a newer check overtook", () => {
  const email = () => container.querySelector('[data-testid="signed-in-email"]')!.textContent;
  const DRAFT = `terroir:pilot-setup:${SECOND}:draft`;

  it.each([["the person before", person(FIRST)], ["a failure", refused], ["an ended sign-in", ended]])("changes nothing on another screen when it is %s", async (_, late) => {
    const changes = vi.fn(); window.addEventListener("terroir:session-changed", changes);
    const menu = held(); account = menu.answer;
    await show("/pilot/today");
    account = person(SECOND);
    await show("/pilot/account");
    sessionStorage.setItem(DRAFT, "typed");
    const again = held(); account = again.answer;
    await menu.reply(late());
    // The menu asks again, and says nothing until that is answered.
    expect(email()).toBe("Checking…");
    await again.reply(person(SECOND)());
    window.removeEventListener("terroir:session-changed", changes);
    expect(email()).toBe("second@example.test");
    expect(changes).not.toHaveBeenCalled(); expect(sessionStorage.getItem(DRAFT)).toBe("typed");
  });

  /** Both screens check again after a return to the tab. The Account page's newer check is answered first. */
  async function bothCheck(newer: Response) {
    account = person(FIRST);
    await show("/pilot/account");
    const menu = held(), page = held(), waiting = [menu, page]; account = () => waiting.shift()!.answer();
    await cameBack();
    reads = 0;
    await page.reply(newer);
    return menu;
  }

  it.each([["an ended sign-in", ended], ["a failure", refused]])("doesn't bring back the person before when the newer check found %s", async (_, newer) => {
    const menu = await bothCheck(newer());
    sessionStorage.setItem(DRAFT, "typed");
    const again = held(); account = again.answer;
    await menu.reply(person(FIRST)());
    expect(email()).toBe("Checking…"); expect(container.textContent).not.toContain("first@example.test");
    expect(sessionStorage.getItem(DRAFT)).toBe("typed");
    await again.reply(newer());
    expect(container.textContent).not.toContain("first@example.test"); expect(reads).toBe(1);
  });

  it("is asked again once for the same person, and both screens settle", async () => {
    const menu = await bothCheck(person(FIRST)());
    account = person(FIRST);
    await menu.reply(person(FIRST)());
    expect(reads).toBe(1); expect(email()).toBe("first@example.test");
    expect(container.querySelector('[data-testid="account-email"]')!.textContent).toBe("first@example.test");
  });

  it("settles as unavailable when a check never got to be sent", async () => {
    account = person(FIRST);
    await show("/pilot/today");
    vi.useFakeTimers();
    const resume = pauseReads();
    try {
      reads = 0;
      await cameBack();
      await act(async () => { await vi.advanceTimersByTimeAsync(READ_LIMIT_MS); });
      expect(reads).toBe(0); expect(email()).toBe("Can't show this right now");
    } finally { resume(); vi.useRealTimers(); }
  });
});
