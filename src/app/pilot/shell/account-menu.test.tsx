import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/domains/personas/workspace-context";
import { announcePilotSessionChange, isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { readFetch } from "@/lib/pilot/read-fetch";
import { SignOutPanel } from "../account/sign-out-panel";
import { WorkspaceNavigation } from "../workspace-navigation";

const route = vi.hoisted(() => ({ pathname: "/pilot/setup", query: "", push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => route.pathname, useSearchParams: () => new URLSearchParams(route.query), useRouter: () => ({ push: route.push, replace: route.replace }) }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("@/components/pilot-assistant", () => ({ PilotAssistantSheet: () => null }));

const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const venue: WorkspaceContext = { kind: "business", tenantId: id(1), tenantName: "Example Group", venueId: id(2), venueName: "Dining room", capabilities: { receive: true, correct: true, service: true, count: true, collection: false } };
const bar: WorkspaceContext = { ...venue, venueId: id(4), venueName: "Bar" };

type Answer = () => Response | Promise<Response>;
const contexts = (...items: WorkspaceContext[]): Answer => () => Response.json({ contexts: items });
const person = (email: string | null): Answer => () => Response.json({ accountId: id(9), email });
let answers: { workspaces: Answer; account: Answer; signOut: Answer };
let sent: string[];
let leave: ReturnType<typeof vi.spyOn>;
const roots: Root[] = [];
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  route.pathname = "/pilot/setup"; route.query = "";
  // Whoever an earlier test left on the page is gone.
  window.dispatchEvent(new Event("terroir:session-changed"));
  sent = [];
  answers = { workspaces: contexts(venue), account: person("first@example.test"), signOut: () => new Response(null, { status: 204 }) };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "DELETE") { sent.push(url); return answers.signOut(); }
    return url === "/api/pilot/account" ? answers.account() : answers.workspaces();
  }));
  leave = vi.spyOn(window.location, "assign").mockImplementation(() => {});
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.restoreAllMocks(); });
async function mount() {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<WorkspaceNavigation />));
  return container;
}
const menu = (container: HTMLElement) => container.querySelector<HTMLElement>('.shell-settings section[aria-label="Account"]');
const email = (container: HTMLElement) => menu(container)?.querySelector('[data-testid="signed-in-email"]')?.textContent;
/** What a person can read: the phone menu hides its contents while it is closed. */
const said = (container: HTMLElement) => [...container.querySelectorAll('[role="alert"]')].filter((node) => !node.closest('.shell-settings[data-open="false"]')).map((node) => node.textContent).join(" ");
const toggle = (container: HTMLElement) => container.querySelector<HTMLButtonElement>(".shell-settings-toggle")!;
const cameBack = () => act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
const signOut = (container: HTMLElement) => menu(container)!.querySelector<HTMLButtonElement>("button")!;

describe("who is signed in, in the settings menu", () => {
  it("shows the email, Account and Sign out with one, many and no workspaces", async () => {
    for (const workspaces of [contexts(venue), contexts(venue, bar), contexts(), () => Response.json({ message: "no" }, { status: 403 })]) {
      answers.workspaces = workspaces;
      const container = await mount();
      expect(email(container)).toBe("first@example.test");
      expect(menu(container)!.querySelector('a[href^="/pilot/account"]')?.textContent).toBe("Account");
      expect(signOut(container).textContent).toBe("Sign out");
    }
  });

  it("keeps the chosen venue in the Account link and marks the account page as current", async () => {
    route.pathname = "/pilot/account"; route.query = `businessId=${id(1)}&venueId=${id(4)}`;
    answers.workspaces = contexts(venue, bar);
    const link = menu(await mount())!.querySelector("a")!;
    expect(link.getAttribute("href")).toBe(`/pilot/account?businessId=${id(1)}&venueId=${id(4)}`);
    expect(link.getAttribute("aria-current")).toBe("page");
  });

  it("offers Sign in and no account when signed out", async () => {
    answers.workspaces = () => new Response(null, { status: 401 });
    const container = await mount();
    expect(menu(container)).toBeNull(); expect(container.querySelector('a[href="/login"]')).not.toBeNull();
    // A return to the tab asks again, and nobody is named or offered a sign-out meanwhile.
    let done!: (response: Response) => void;
    answers.workspaces = () => new Promise<Response>((resolve) => { done = resolve; });
    await cameBack();
    expect(menu(container)).toBeNull(); expect(container.querySelector('a[href="/login"]')).not.toBeNull();
    await act(async () => done(Response.json({ contexts: [venue] })));
    expect(email(container)).toBe("first@example.test");
  });

  it("still signs out when the venue list or the email can't be read", async () => {
    answers.workspaces = () => new Response(null, { status: 503 });
    answers.account = () => new Response(null, { status: 503 });
    const container = await mount();
    expect(email(container)).toBe("Can't show this right now");
    await act(async () => signOut(container).click());
    expect(sent).toEqual(["/api/pilot/session"]); expect(leave).toHaveBeenCalledExactlyOnceWith("/login");
  });

  it("shows the email and signs out while the venue list never answers", async () => {
    answers.workspaces = () => new Promise<Response>(() => {});
    const container = await mount();
    expect(email(container)).toBe("first@example.test");
    await act(async () => signOut(container).click());
    expect(leave).toHaveBeenCalledExactlyOnceWith("/login");
  });

  it("drops the previous person's email at once and ignores a late answer about them", async () => {
    let late!: (response: Response) => void;
    answers.account = () => new Promise<Response>((done) => { late = done; });
    const container = await mount();
    answers.account = person("second@example.test");
    await act(async () => { announcePilotSessionChange(); });
    await act(async () => { late(Response.json({ accountId: id(9), email: "first@example.test" })); });
    expect(email(container)).toBe("second@example.test");

    let next!: (response: Response) => void;
    answers.account = () => new Promise<Response>((done) => { next = done; });
    await cameBack();
    expect(container.textContent).not.toContain("second@example.test");
    await act(async () => { next(Response.json({ accountId: id(9), email: "third@example.test" })); });
    expect(email(container)).toBe("third@example.test");
  });
});

describe("signing out from the settings menu", () => {
  it("sends one request and leaves for the sign-in page", async () => {
    let done!: (response: Response) => void;
    answers.signOut = () => new Promise<Response>((resolve) => { done = resolve; });
    const container = await mount(); const button = signOut(container);
    await act(async () => { button.click(); button.click(); });
    await act(async () => button.click());
    expect(sent).toEqual([`/api/pilot/session?account=${id(9)}`]); expect(button.textContent).toBe("Signing out…"); expect(leave).not.toHaveBeenCalled();
    await act(async () => done(new Response(null, { status: 204 })));
    expect(leave).toHaveBeenCalledExactlyOnceWith("/login");
  });

  it("sends nothing when an open draft refuses, and says why", async () => {
    const container = await mount();
    const refuse = (event: Event) => event.preventDefault(); window.addEventListener("terroir:workspace-navigation", refuse);
    try { await act(async () => signOut(container).click()); } finally { window.removeEventListener("terroir:workspace-navigation", refuse); }
    expect(sent).toEqual([]); expect(leave).not.toHaveBeenCalled();
    expect(said(container)).toContain("isn't saved");
    // A return to the tab changes nothing about it; another screen does.
    await cameBack(); expect(said(container)).toContain("isn't saved");
    route.pathname = "/pilot/today";
    await act(async () => roots.at(-1)!.render(<WorkspaceNavigation />));
    expect(said(container)).toBe("");
  });

  it("says the person is still signed in when it fails, and can be tried again", async () => {
    answers.signOut = () => Response.json({ message: "down" }, { status: 503 });
    const container = await mount();
    await act(async () => signOut(container).click());
    expect(said(container)).toContain("you're still signed in on this device");
    expect(email(container)).toBe("first@example.test"); expect(leave).not.toHaveBeenCalled();
    answers.signOut = () => new Response(null, { status: 204 });
    await act(async () => signOut(container).click());
    expect(leave).toHaveBeenCalledExactlyOnceWith("/login");
  });

  it("still says so when the person left the tab and came back before it failed", async () => {
    let done!: (response: Response) => void;
    answers.signOut = () => new Promise<Response>((resolve) => { done = resolve; });
    const container = await mount();
    await act(async () => toggle(container).click());
    await act(async () => signOut(container).click());
    answers.workspaces = () => new Promise<Response>(() => {});
    await cameBack();
    expect(toggle(container).getAttribute("aria-expanded")).toBe("false"); expect(signOut(container).textContent).toBe("Signing out…");
    await act(async () => done(new Response(null, { status: 503 })));
    expect(said(container)).toContain("you're still signed in on this device"); expect(signOut(container).textContent).toBe("Sign out");
  });

  it("does not tell the next person about it", async () => {
    let done!: (response: Response) => void;
    answers.signOut = () => new Promise<Response>((resolve) => { done = resolve; });
    const container = await mount();
    await act(async () => signOut(container).click());
    await act(async () => announcePilotSessionChange());
    await act(async () => done(new Response(null, { status: 503 })));
    expect(said(container)).toBe("");
    answers.signOut = () => new Response(null, { status: 503 });
    await act(async () => signOut(container).click()); expect(said(container)).toContain("still signed in");
    await act(async () => announcePilotSessionChange()); expect(said(container)).toBe("");
  });

  it("starts over when a return to the tab finds someone else, and keeps no setup typing of the person before", async () => {
    answers.signOut = () => new Response(null, { status: 503 });
    const container = await mount();
    await act(async () => signOut(container).click()); expect(said(container)).toContain("still signed in");
    sessionStorage.setItem("terroir:pilot-setup:someone:draft", "typed");
    answers.account = () => Response.json({ accountId: id(8), email: "second@example.test" });
    await cameBack();
    expect(said(container)).toBe(""); expect(email(container)).toBe("second@example.test"); expect(sessionStorage.length).toBe(0);
  });

  it("keeps a person's own setup typing when they sign in again elsewhere, and drops it when they sign out", async () => {
    const container = await mount(); const draft = `terroir:pilot-setup:${id(9)}:draft`;
    sessionStorage.setItem(draft, "typed");
    await act(async () => announcePilotSessionChange());
    expect(sessionStorage.getItem(draft)).toBe("typed");
    answers.signOut = () => new Response(null, { status: 503 });
    await act(async () => signOut(container).click()); expect(sessionStorage.getItem(draft)).toBe("typed");
    answers.signOut = () => new Response(null, { status: 204 });
    await act(async () => signOut(container).click()); expect(sessionStorage.length).toBe(0);
  });

  it.each([
    ["the tab is told of a sign-out elsewhere", "/pilot/setup", announcePilotSessionChange],
    ["a return to the tab finds nobody signed in", "/pilot/bottles", () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); }],
    ["the tab shows the tour", "/pilot/tour", announcePilotSessionChange],
    ["any screen's own read is the first to hear it", "/pilot/service", () => readFetch("/api/pilot/account").then(() => undefined)],
  ])("takes messages that wait in the tab away when %s, and leaves setup typing for the same person", async (_when, pathname, tell) => {
    route.pathname = pathname;
    const [setup, inbox] = ["draft", "draft:inbox:v1"].map((slot) => `terroir:pilot-setup:${id(9)}:${slot}`);
    sessionStorage.setItem(setup, "typed"); sessionStorage.setItem(inbox, "Only for Ana");
    await mount();
    expect(sessionStorage.getItem(inbox)).toBe("Only for Ana");
    answers.workspaces = answers.account = () => new Response(null, { status: 401 });
    await act(async () => tell());
    expect(sessionStorage.getItem(inbox)).toBeNull(); expect(sessionStorage.getItem(setup)).toBe("typed");
    sessionStorage.clear();
  });

  it("frees the button for the next person, and the earlier answer never takes their own busy state", async () => {
    const replies: ((response: Response) => void)[] = [];
    answers.signOut = () => new Promise<Response>((resolve) => { replies.push(resolve); });
    const container = await mount();
    await act(async () => signOut(container).click());
    answers.account = () => Response.json({ accountId: id(8), email: "second@example.test" });
    await act(async () => announcePilotSessionChange());
    expect(signOut(container).textContent).toBe("Sign out");
    await act(async () => signOut(container).click());
    expect(sent.at(-1)).toBe(`/api/pilot/session?account=${id(8)}`);
    await act(async () => replies[0](new Response(null, { status: 503 })));
    expect(signOut(container).textContent).toBe("Signing out…");
    await act(async () => replies[1](new Response(null, { status: 503 })));
    expect(signOut(container).textContent).toBe("Sign out"); expect(said(container)).toContain("still signed in");
  });

  it("tells the person here now why an earlier screen's sign-out did nothing", async () => {
    const container = await mount();
    answers.signOut = () => new Response(null, { status: 409 });
    answers.account = () => Response.json({ accountId: id(8), email: "second@example.test" });
    await act(async () => signOut(container).click());
    expect(said(container)).toContain("Someone else is signed in on this device now, so nothing was signed out");
    expect(email(container)).toBe("second@example.test"); expect(leave).not.toHaveBeenCalled();
    // It was said to them, not to whoever comes after.
    await act(async () => announcePilotSessionChange());
    expect(said(container)).toBe("");
  });

  it("says it to the next person only, even when the page learned who they are first", async () => {
    const container = await mount();
    let reply!: (response: Response) => void;
    answers.signOut = () => new Promise<Response>((resolve) => { reply = resolve; });
    await act(async () => signOut(container).click());
    answers.account = () => Response.json({ accountId: id(8), email: "second@example.test" });
    await act(async () => {
      reply(new Response(null, { status: 409 }));
      // The change is noticed after the answer was read, and before this menu hears of it.
      const recheck = (event: Event) => { if (isPilotVisibilityCheck(event)) { window.removeEventListener("terroir:session-changed", recheck); window.dispatchEvent(new Event("terroir:session-changed")); } };
      window.addEventListener("terroir:session-changed", recheck);
    });
    expect(said(container)).toContain("Someone else is signed in on this device now");
    await act(async () => announcePilotSessionChange());
    expect(said(container)).toBe("");
  });

  it("waits for a sign-out on every device, and the account page waits for this one", async () => {
    const replies: ((response: Response) => void)[] = [];
    answers.signOut = () => new Promise<Response>((resolve) => { replies.push(resolve); });
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container); roots.push(root);
    await act(async () => root.render(<><WorkspaceNavigation /><SignOutPanel accountKnown onSessionEnded={() => {}} onSomeoneElse={() => {}} /></>));
    const press = (text: string) => [...container.querySelectorAll("button")].find((node) => node.textContent === text)!;
    await act(async () => press("Sign out on every device").click());
    await act(async () => press("Yes, sign out everywhere").click());
    await act(async () => signOut(container).click());
    expect(sent).toEqual([`/api/pilot/session?scope=everywhere&account=${id(9)}`]); expect(leave).not.toHaveBeenCalled();
    await act(async () => replies[0](new Response(null, { status: 503 })));
    expect(said(container)).toContain("couldn't confirm that every device");
    expect(sent).toEqual([`/api/pilot/session?scope=everywhere&account=${id(9)}`, `/api/pilot/session?account=${id(9)}`]);
    expect(press("Yes, sign out everywhere").disabled).toBe(true);
    await act(async () => replies[1](new Response(null, { status: 503 })));
    expect(press("Yes, sign out everywhere").disabled).toBe(false); expect(leave).not.toHaveBeenCalled();
  });
});
