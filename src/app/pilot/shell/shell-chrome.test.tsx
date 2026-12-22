import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/domains/personas/workspace-context";
import { homeRedirect, NO_BUSINESS_DESTINATION } from "../home/home-destination";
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
async function mount(contexts: WorkspaceContext[]) {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(Response.json({ contexts }))));
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<WorkspaceNavigation />));
  return container;
}

describe("pilot shell chrome", () => {
  it("shows the whole current venue name with its business, outside the select", async () => {
    const container = await mount([longVenue, second]);
    expect(container.querySelector(".lit-rack-venue-name")?.textContent).toBe("The Long Dining Room on the Upper Terrace");
    expect(container.querySelector(".lit-rack-venue-detail")?.textContent).toBe("Maison Example Restaurant Group");
    expect(container.querySelector("label.lit-rack-venue select")).not.toBeNull();
  });

  it("shows a single workspace as plain text rather than a one-option picker", async () => {
    const container = await mount([longVenue]);
    expect(container.querySelector("select")).toBeNull();
    expect(container.querySelector(".lit-rack-venue")?.textContent).toContain("The Long Dining Room on the Upper Terrace");
  });

  it("puts the work before Ask and Ask before the settings, which end with the theme", async () => {
    const container = await mount([longVenue, personal]);
    const rail = container.querySelector(".lit-rack-rail")!;
    const order = [...rail.querySelectorAll('nav[aria-label="Workspace sections"], .lit-rack-settings, [role="group"]')].map((node) => node.getAttribute("aria-label") ?? node.className);
    expect(order[0]).toBe("Workspace sections");
    expect(order.slice(1).join(" ")).toContain("lit-rack-settings");
    const settings = container.querySelector(".lit-rack-settings")!;
    expect(settings.lastElementChild?.getAttribute("role")).toBe("group");
    expect(settings.textContent).toContain("Personalize");
    expect(container.querySelectorAll('[data-testid="global-ask-trigger"]')).toHaveLength(1);
    expect(container.querySelector('[data-testid="global-ask-trigger"]')?.closest(".lit-rack-settings")).toBeNull();
  });

  it("opens the phone settings menu, moves focus in, and Escape returns focus to the button", async () => {
    const container = await mount([longVenue]);
    const toggle = container.querySelector<HTMLButtonElement>(".lit-rack-settings-toggle")!;
    const panel = container.querySelector<HTMLElement>(".lit-rack-settings")!;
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
    await act(async () => container.querySelector<HTMLButtonElement>(".lit-rack-settings-toggle")!.click());
    const panel = container.querySelector<HTMLElement>(".lit-rack-settings")!;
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
    await act(async () => container.querySelector<HTMLButtonElement>(".lit-rack-settings-toggle")!.click());
    const panel = container.querySelector<HTMLElement>(".lit-rack-settings")!;
    expect(panel.dataset.open).toBe("true");
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    expect(panel.dataset.open).toBe("false");
  });
});

describe("navigation extension points", () => {
  it("keeps the manage list empty until its pages exist", () => {
    expect(manageEntries(longVenue)).toEqual([]);
    expect(workEntries(longVenue).map((entry) => entry.label)).toEqual(["Today", "Service", "Receive", "Count", "Discover"]);
  });

  it("sends no one to setup until the setup page is registered", () => {
    expect(NO_BUSINESS_DESTINATION).toBeNull();
    expect(homeRedirect("/pilot", [])).toBeNull();
    expect(homeRedirect("/pilot", [personal])).toBeNull();
  });
});
