import { act, createElement, startTransition, useLayoutEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/domains/personas/workspace-context";
import { homeRedirect } from "../home/home-destination";
import { WorkspaceNavigation } from "../workspace-navigation";
import { manageEntries, workEntries } from "./navigation-entries";

const route = vi.hoisted(() => ({ pathname: "/pilot/today", query: "", push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => route.pathname, useSearchParams: () => new URLSearchParams(route.query), useRouter: () => ({ push: route.push, replace: route.replace }) }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("@/components/pilot-assistant", () => ({ PilotAssistantSheet: () => createElement("section", null, createElement("button", { type: "button" }, "Inside the sheet")) }));

const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const longVenue: WorkspaceContext = { kind: "business", tenantId: id(1), tenantName: "Maison Example Restaurant Group", venueId: id(2), venueName: "The Long Dining Room on the Upper Terrace", capabilities: { receive: true, correct: true, service: true, count: true, collection: false } };
const second: WorkspaceContext = { ...longVenue, venueId: id(4), venueName: "Bar" };
const personal: WorkspaceContext = { kind: "personal", tenantId: id(3), tenantName: "Private cellar", venueId: null, capabilities: { receive: false, correct: false, service: false, count: false, collection: true } };

const roots: Root[] = [];
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  route.pathname = "/pilot/today"; route.query = `businessId=${longVenue.tenantId}&venueId=${longVenue.venueId}`;
  route.push.mockReset(); route.replace.mockReset();
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });
async function mount(contexts: WorkspaceContext[], account: { member?: true } = {}) {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(Response.json({ ...account, contexts }))));
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<WorkspaceNavigation />));
  return container;
}

describe("pilot shell chrome", () => {
  it("shows the whole current venue name with its business, outside the select", async () => {
    const container = await mount([longVenue, second]);
    expect(container.querySelector(".shell-venue-name")?.textContent).toBe("The Long Dining Room on the Upper Terrace");
    expect(container.querySelector(".shell-venue-detail")?.textContent).toBe("Maison Example Restaurant Group");
    // Straight inside the card it covers, with one arrow.
    expect(container.querySelector("label.shell-venue > select.shell-venue-select")).not.toBeNull();
    expect(container.querySelectorAll(".shell-venue svg")).toHaveLength(1);
  });

  it("shows a single workspace as plain text rather than a one-option picker", async () => {
    const container = await mount([longVenue]);
    expect(container.querySelector("select")).toBeNull();
    expect(container.querySelector(".shell-venue")?.textContent).toContain("The Long Dining Room on the Upper Terrace");
    // The phone bar may cut both names, so the settings menu says them in full.
    expect(container.querySelector(".shell-settings .shell-current")?.textContent).toContain("The Long Dining Room on the Upper Terrace · Maison Example Restaurant Group");
  });

  it("puts Ask between the work and the settings in the sidebar, and in the bar on a phone, always by name", async () => {
    const inOrder = (container: HTMLElement) => [...container.querySelectorAll('nav[aria-label="Workspace sections"], [data-testid="global-ask-trigger"], .shell-settings')].map((node) => node.className.split(" ")[0]);
    const width = (wide: boolean) => vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: wide, addEventListener: () => {}, removeEventListener: () => {} }));
    width(false);
    const phone = await mount([longVenue]);
    expect(inOrder(phone)).toEqual(["shell-ask", "shell-tabs", "shell-settings"]);
    expect(phone.querySelector('[data-testid="global-ask-trigger"]')?.textContent?.trim()).toBe("Ask Terroir");
    width(true);
    expect(inOrder(await mount([longVenue]))).toEqual(["shell-tabs", "shell-ask", "shell-settings"]);
  });

  it("puts the work before Ask and Ask before the settings, which end with the theme", async () => {
    const container = await mount([longVenue, personal]);
    const rail = container.querySelector(".shell-rail")!;
    const order = [...rail.querySelectorAll('nav[aria-label="Workspace sections"], .shell-settings, [role="group"]')].map((node) => node.getAttribute("aria-label") ?? node.className);
    expect(order[0]).toBe("Workspace sections");
    expect(order.slice(1).join(" ")).toContain("shell-settings");
    const settings = container.querySelector(".shell-settings")!;
    expect(settings.lastElementChild?.getAttribute("role")).toBe("group");
    expect(settings.textContent).toContain("Personalize");
    expect(container.querySelectorAll('[data-testid="global-ask-trigger"]')).toHaveLength(1);
    expect(container.querySelector('[data-testid="global-ask-trigger"]')?.closest(".shell-settings")).toBeNull();
  });

  it("opens the phone settings menu, moves focus in, and Escape returns focus to the button", async () => {
    const container = await mount([longVenue]);
    const toggle = container.querySelector<HTMLButtonElement>(".shell-settings-toggle")!;
    const panel = container.querySelector<HTMLElement>(".shell-settings")!;
    expect(toggle.getAttribute("aria-controls")).toBe(panel.id);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(panel.dataset.open).toBe("false");
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(panel.contains(document.activeElement)).toBe(true);
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(panel.dataset.open).toBe("false");
    expect(document.activeElement).toBe(toggle);
  });

  it("opens Ask Terroir from the chrome button and returns focus to it on Escape", async () => {
    const container = await mount([longVenue]);
    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="global-ask-trigger"]')!;
    expect(trigger.closest("header")).not.toBeNull();
    trigger.focus();
    await act(async () => trigger.click());
    const drawer = container.querySelector<HTMLElement>('[data-testid="global-ask-drawer"]')!;
    expect(drawer.hidden).toBe(false);
    expect(drawer.closest("header")).toBeNull();
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(drawer.hidden).toBe(true);
    expect(document.activeElement).toBe(trigger);
  });

  it("closes the settings menu when focus moves on to the page", async () => {
    const container = await mount([longVenue]);
    const outside = document.createElement("button"); document.body.append(outside);
    await act(async () => container.querySelector<HTMLButtonElement>(".shell-settings-toggle")!.click());
    const panel = container.querySelector<HTMLElement>(".shell-settings")!;
    expect(panel.dataset.open).toBe("true");
    await act(async () => outside.focus());
    expect(panel.dataset.open).toBe("false");
    expect(document.activeElement).toBe(outside);
  });

  it("keeps Tab inside the venue picker while Ask Terroir is open", async () => {
    route.query = `tenantId=${personal.tenantId}`;
    const container = await mount([personal, longVenue, second]);
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="global-ask-trigger"]')!.click());
    const stops = [...container.querySelectorAll<HTMLElement>('[data-testid="global-ask-drawer"] button')];
    expect(stops.length).toBeGreaterThan(1);
    const tab = (shiftKey: boolean) => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey, cancelable: true })); });
    stops.at(-1)!.focus(); await tab(false);
    expect(document.activeElement).toBe(stops[0]);
    await tab(true);
    expect(document.activeElement).toBe(stops.at(-1));
  });

  it("offers sign-in as a plain document link when signed out", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container); roots.push(root);
    await act(async () => root.render(<WorkspaceNavigation />));
    const link = container.querySelector<HTMLAnchorElement>('a[href="/login"]')!;
    expect(link.textContent).toBe("Sign in");
    const keepWork = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener("terroir:workspace-navigation", keepWork);
    try {
      const click = new MouseEvent("click", { bubbles: true, cancelable: true });
      await act(async () => { link.dispatchEvent(click); });
      expect(keepWork).toHaveBeenCalledOnce();
      expect(click.defaultPrevented).toBe(true);
      const newTab = new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true });
      await act(async () => { link.dispatchEvent(newTab); });
      expect(keepWork).toHaveBeenCalledOnce();
    } finally { window.removeEventListener("terroir:workspace-navigation", keepWork); }
  });

  it("closes the settings menu when the session changes", async () => {
    const container = await mount([longVenue]);
    await act(async () => container.querySelector<HTMLButtonElement>(".shell-settings-toggle")!.click());
    const panel = container.querySelector<HTMLElement>(".shell-settings")!;
    expect(panel.dataset.open).toBe("true");
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    expect(panel.dataset.open).toBe("false");
  });
});

describe("running the business", () => {
  const owner: WorkspaceContext = { ...longVenue, owner: true };
  it("lists Purchasing for everyone at a venue, and Set up, Venue settings and Team only for the business's owner", async () => {
    const scope = `?businessId=${id(1)}&venueId=${id(2)}`;
    const purchasing = ["Purchasing", `/pilot/purchasing${scope}`];
    expect(manageEntries(longVenue).map((entry) => [entry.label, entry.href])).toEqual([purchasing]); expect(manageEntries(personal)).toEqual([]);
    expect(manageEntries(owner).map((entry) => [entry.label, entry.href])).toEqual([purchasing, ["Set up", `/pilot/setup${scope}`], ["Venue settings", `/pilot/setup/venue${scope}`], ["Team", `/pilot/team${scope}`]]);
    expect(workEntries(owner).map((entry) => entry.label)).toEqual(["Today", "Service", "Receive", "Count", "Discover"]);
    const container = await mount([owner]);
    expect([...container.querySelectorAll('nav[aria-label="Manage"] a')].map((link) => link.textContent)).toEqual(["Purchasing", "Set up", "Venue settings", "Team"]);
    expect([...(await mount([longVenue])).querySelectorAll('nav[aria-label="Manage"] a')].map((link) => link.textContent)).toEqual(["Purchasing"]);
    route.query = `tenantId=${personal.tenantId}`;
    const cellar = await mount([personal]);
    expect(cellar.textContent).toContain(personal.tenantName);
    expect(cellar.querySelector("a[href^='/pilot/collection']")).not.toBeNull();
    expect(cellar.querySelector('nav[aria-label="Manage"]')).toBeNull();
  });

  it("sends an account that can open nothing yet from the home page to setup, and no one else", async () => {
    expect(homeRedirect("/pilot", [])).toBe("/pilot/setup"); expect(homeRedirect("/pilot/today", [])).toBeNull();
    expect(homeRedirect("/pilot", [personal])).toBeNull(); expect(homeRedirect("/pilot", [longVenue])).toBeNull();
    route.pathname = "/pilot"; route.query = "";
    await mount([longVenue]); expect(route.replace).not.toHaveBeenCalled();
    await mount([]); expect(route.replace).toHaveBeenCalledWith("/pilot/setup");
  });

  it("sends a member who has not finished joining to join, from every page that only a restaurant could use", async () => {
    for (const from of ["/pilot", "/pilot/start", "/pilot/setup"]) {
      route.pathname = from; route.query = ""; route.replace.mockReset();
      await mount([], { member: true }); expect(route.replace.mock.calls, from).toEqual([["/pilot/people/join"]]);
    }
    for (const from of ["/pilot/people/join", "/pilot/account", "/pilot/wines"]) expect(homeRedirect(from, [], true), from).toBeNull();
    route.pathname = "/pilot"; route.replace.mockReset();
    await mount([personal], { member: true }); expect(route.replace).not.toHaveBeenCalled();
    for (const from of ["/pilot/start", "/pilot/setup"]) expect(homeRedirect(from, []), from).toBeNull();
  });

  it.each<[string, () => Promise<Response>]>([["is still on its way", () => new Promise<Response>(() => {})], ["fails", async () => new Response(null, { status: 503 })]])("never sends a member back to join on the answer from before they joined, also when the read on the join page %s", async (_how, onJoin) => {
    let answer: () => Promise<Response> = async () => Response.json({ member: true, contexts: [] });
    vi.stubGlobal("fetch", vi.fn(() => answer()));
    route.query = "";
    const root = createRoot(document.body.appendChild(document.createElement("div"))); roots.push(root);
    const open = (pathname: string, next: () => Promise<Response>) => act(async () => { route.pathname = pathname; answer = next; root.render(<WorkspaceNavigation />); });
    await open("/pilot", answer); expect(route.replace.mock.calls).toEqual([["/pilot/people/join"]]);
    route.replace.mockReset();
    await open("/pilot/people/join", onJoin);
    let joined!: (response: Response) => void;
    await open("/pilot", () => new Promise<Response>((done) => { joined = done; }));
    expect(route.replace).not.toHaveBeenCalled();
    await act(async () => { joined(Response.json({ member: true, contexts: [personal] })); });
    expect(route.replace).not.toHaveBeenCalled();
    await open("/pilot/start", async () => Response.json({ member: true, contexts: [] }));
    expect(route.replace.mock.calls).toEqual([["/pilot/people/join"]]);
  });

  it("sends no one away on the join page's answer when it lands just as the home page appears", async () => {
    const reads: ((answer: Response) => void)[] = [];
    vi.stubGlobal("fetch", vi.fn((url: string) => new Promise<Response>((done) => { if (url === "/api/pilot/workspaces") reads[reads.length] = done; })));
    route.pathname = "/pilot/people/join"; route.query = "";
    const root = createRoot(document.body.appendChild(document.createElement("div"))); roots.push(root);
    await act(async () => root.render(<WorkspaceNavigation />));
    // Shown, with the read of the page before not stopped yet: only a layout effect in a transition, as a link makes, runs then.
    const Arrival = () => { useLayoutEffect(() => reads[0](Response.json({ member: true, contexts: [] })), []); return null; };
    const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };
    globals.IS_REACT_ACT_ENVIRONMENT = false;
    route.pathname = "/pilot"; startTransition(() => root.render(<><WorkspaceNavigation /><Arrival /></>));
    await new Promise((done) => setTimeout(done, 50));
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    expect(reads).toHaveLength(2); expect(route.replace).not.toHaveBeenCalled();
  });

  it.each<[string, () => Response, string]>([
    ["a restaurant account with no access", () => new Response(null, { status: 403 }), "/pilot/setup"],
    ["a member who has not finished joining", () => Response.json({ member: true, contexts: [] }), "/pilot/people/join"],
  ])("offers another try when the read on the home page fails, then still sends %s on", async (_who, answer, destination) => {
    const read = vi.fn(async () => answer()); vi.stubGlobal("fetch", read);
    route.pathname = "/pilot/account"; route.query = "";
    const root = createRoot(document.body.appendChild(document.createElement("div"))); roots.push(root);
    await act(async () => root.render(<WorkspaceNavigation />));
    route.pathname = "/pilot"; read.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await act(async () => root.render(<WorkspaceNavigation />));
    expect(document.body.textContent).toContain("Workspace navigation is unavailable"); expect(route.replace).not.toHaveBeenCalled();
    await act(async () => { [...document.querySelectorAll("button")].find((button) => button.textContent === "Try again")!.click(); });
    expect(route.replace.mock.calls).toEqual([[destination]]);
  });

  it("asks an open screen once, not on every return to the tab, and again when the session changes", async () => {
    route.pathname = "/pilot"; route.query = "";
    const stay = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener("terroir:workspace-navigation", stay);
    try {
      await mount([]);
      expect(stay).toHaveBeenCalledOnce(); expect(route.replace).not.toHaveBeenCalled();
      await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
      expect(stay).toHaveBeenCalledOnce();
      await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
      expect(stay).toHaveBeenCalledTimes(2); expect(route.replace).not.toHaveBeenCalled();
    } finally { window.removeEventListener("terroir:workspace-navigation", stay); }
  });

  it("treats a refused access read as nothing yet, and a failed one as unavailable", async () => {
    route.pathname = "/pilot"; route.query = "";
    const answer = async (status: number) => {
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({ message: "no" }, { status })));
      const container = document.createElement("div"); document.body.append(container);
      const root = createRoot(container); roots.push(root);
      await act(async () => root.render(<WorkspaceNavigation />)); return container;
    };
    expect((await answer(503)).textContent).toContain("Workspace navigation is unavailable"); expect(route.replace).not.toHaveBeenCalled();
    expect((await answer(403)).textContent).not.toContain("unavailable"); expect(route.replace).toHaveBeenCalledWith("/pilot/setup");
  });
});
