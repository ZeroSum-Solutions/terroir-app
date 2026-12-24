import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PERSONA_STORAGE_KEY, type PersonaPreference } from "@/domains/personas/preferences";
import type { WorkspaceContext } from "@/domains/personas/workspace-context";
import { announcePilotSessionChange } from "@/lib/pilot/navigation-events";
import { StartClient } from "./start-client";
const route = vi.hoisted(() => ({ query: "", push: vi.fn(), choice: { version: 1, mode: "collector", goal: "browse" } as PersonaPreference }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(route.query), useRouter: () => ({ push: route.push }) }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("@/components/terroir-ui/persona-onboarding", () => ({ PersonaOnboarding: ({ onComplete, modes, counting, arrived }: { onComplete: (choice: PersonaPreference) => void; modes: string[]; counting: boolean; arrived: boolean }) => <button data-modes={modes?.join(" ")} data-counting={counting} data-arrived={arrived} onClick={() => onComplete(route.choice)}>Choose collection</button> }));
const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const venue: WorkspaceContext = { kind: "business", tenantId: id(1), tenantName: "Venue owner", venueId: id(2), venueName: "Dining room", capabilities: { receive: false, correct: false, service: true, count: false, collection: false } };
const personal: WorkspaceContext = { kind: "personal", tenantId: id(3), tenantName: "Private owner", venueId: null, capabilities: { receive: false, correct: false, service: false, count: false, collection: true } };
const roots: Root[] = [];
beforeEach(() => { (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear(); route.query = `businessId=${venue.tenantId}&venueId=${venue.venueId}`; route.push.mockReset(); route.choice = { version: 1, mode: "collector", goal: "browse" }; });
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; localStorage.clear(); vi.unstubAllGlobals(); });
async function mount() { const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root); await act(async () => root.render(<StartClient />)); return { container, root }; }

describe("real workspace onboarding", () => {
  it("cannot restore old ready choices from a response arriving during the session-change batch", async () => {
    let old!: (response: Response) => void; let current!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn()
      .mockReturnValueOnce(new Promise<Response>(done => { old = done; }))
      .mockReturnValueOnce(new Promise<Response>(done => { current = done; })));
    const { container } = await mount();
    await act(async () => {
      announcePilotSessionChange(); old(Response.json({ contexts: [venue] })); await Promise.resolve();
    });
    expect(container.querySelector("button")).toBeNull();
    await act(async () => current(new Response(null, { status: 401 })));
    expect(container.textContent).toContain("signing in");
  });
  it("does not carry a result or scope destination into another workspace", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ contexts: [venue, personal] })));
    const { container, root } = await mount(); await act(async () => container.querySelector("button")!.click());
    expect(container.querySelector("a")?.getAttribute("href")).toContain(`businessId=${venue.tenantId}`);
    expect(route.push).not.toHaveBeenCalled();
    route.query = `tenantId=${personal.tenantId}`; await act(async () => root.render(<StartClient />));
    expect(container.querySelector("a")).toBeNull(); expect(container.textContent).toBe("Choose collection");
  });
  it("sends a former counter to the work they still have, and forgets the goal they can no longer use", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ contexts: [venue, personal] })));
    route.choice = { version: 1, mode: "service", goal: "reconcile", serviceRole: "owner" };
    const { container } = await mount(); await act(async () => container.querySelector("button")!.click());
    expect(route.push).toHaveBeenCalledExactlyOnceWith(`/pilot/service?businessId=${venue.tenantId}&venueId=${venue.venueId}`);
    expect(JSON.parse(localStorage.getItem(PERSONA_STORAGE_KEY)!)).toEqual({ version: 1, mode: "service", goal: "find", serviceRole: "owner" });
  });
  it("never says a choice was saved when this browser refused to keep it", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ contexts: [venue, personal] })));
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => { throw new Error("blocked"); }, removeItem: vi.fn(), clear: vi.fn() });
    const { container } = await mount(); await act(async () => container.querySelector("button")!.click());
    const said = container.querySelector('[role="status"]')?.textContent;
    expect(said).toContain("couldn’t save your choice"); expect(said).toContain("can’t open that in this workspace"); expect(said).not.toContain("is saved");
  });
  it("has one page heading while loading, signed out, unavailable, choosing a workspace and after a choice", async () => {
    let answer!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(new Promise<Response>((done) => { answer = done; })).mockResolvedValueOnce(new Response(null, { status: 503 })).mockImplementation(async () => Response.json({ contexts: [venue, personal] })));
    const { container, root } = await mount(); const headings = () => container.querySelectorAll("h1").length;
    expect(headings()).toBe(1);
    await act(async () => answer(new Response(null, { status: 401 }))); expect(container.textContent).toContain("signing in"); expect(headings()).toBe(1);
    await act(async () => announcePilotSessionChange()); expect(container.querySelector('[role="alert"]')).not.toBeNull(); expect(headings()).toBe(1);
    await act(async () => announcePilotSessionChange()); await act(async () => container.querySelector("button")!.click());
    expect(container.querySelector('[role="status"]')).not.toBeNull(); expect(headings()).toBe(1);
    route.query = ""; await act(async () => root.render(<StartClient />)); expect(container.textContent).toContain("Choose a workspace first"); expect(headings()).toBe(1);
  });
  it("offers counting to someone who may count and serve, opens Count, and says when a press here led to the question", async () => {
    const both = { ...venue, capabilities: { ...venue.capabilities, count: true } };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ contexts: [both, personal] })));
    route.query = ""; route.choice = { version: 1, mode: "service", goal: "reconcile", serviceRole: "server" };
    const { container, root } = await mount();
    const link = [...container.querySelectorAll("a")].find((item) => item.textContent?.includes("Dining room"))!;
    link.addEventListener("click", (event) => event.preventDefault());
    await act(async () => link.click());
    route.query = `businessId=${venue.tenantId}&venueId=${venue.venueId}`; await act(async () => root.render(<StartClient />));
    expect(container.querySelector("button")!.dataset).toMatchObject({ counting: "true", arrived: "true" });
    await act(async () => container.querySelector("button")!.click());
    expect(route.push).toHaveBeenCalledExactlyOnceWith(`/pilot/count?businessId=${venue.tenantId}&venueId=${venue.venueId}`);
  });
  it("offers a wine collection only where one can be opened", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ contexts: [venue, personal] })));
    const { container, root } = await mount();
    expect(container.querySelector("button")!.dataset.modes).toBe("service discovery");
    route.query = `tenantId=${personal.tenantId}`; await act(async () => root.render(<StartClient />));
    expect(container.querySelector("button")!.dataset.modes).toBe("collector discovery");
  });
  it("offers no wine collection in a personal workspace that can't open one", async () => {
    const closed = { ...personal, capabilities: { ...personal.capabilities, collection: false } };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ contexts: [venue, closed] })));
    route.query = `tenantId=${closed.tenantId}`;
    const { container } = await mount();
    expect(container.querySelector("button")!.dataset.modes).toBe("discovery");
  });
  it("removes choices on a session change before the next authentication response", async () => {
    let resolve!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ contexts: [venue] })).mockReturnValueOnce(new Promise<Response>((done) => { resolve = done; })));
    const { container } = await mount(); expect(container.querySelector("button")).not.toBeNull();
    await act(async () => announcePilotSessionChange()); expect(container.querySelector("button")).toBeNull(); expect(container.textContent).toContain("Loading");
    await act(async () => resolve(new Response(null, { status: 401 }))); expect(container.textContent).toContain("signing in");
  });
});

describe("a click meant for another tab", () => {
  const heard = vi.fn();
  const refuse = (event: Event) => { heard((event as CustomEvent).detail); event.preventDefault(); };
  beforeEach(() => { heard.mockReset(); window.addEventListener("terroir:workspace-navigation", refuse); });
  afterEach(() => window.removeEventListener("terroir:workspace-navigation", refuse));
  const press = (link: Element, init: MouseEventInit = {}) => { const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init }); link.dispatchEvent(event); return event; };
  async function chooser() {
    route.query = "";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ contexts: [venue, personal] })));
    return mount();
  }
  async function arrivedAfterChoosing(root: Root, container: Element) {
    route.query = `businessId=${venue.tenantId}&venueId=${venue.venueId}`;
    await act(async () => root.render(<StartClient />));
    return container.querySelector("button")?.getAttribute("data-arrived");
  }

  it.each([["ctrl", { ctrlKey: true }], ["meta", { metaKey: true }]])("is not asked about or stopped on a workspace link, and does not count as arriving (%s click)", async (_name, init) => {
    const { container, root } = await chooser();
    const link = container.querySelector("a")!;
    expect(press(link, init).defaultPrevented).toBe(false);
    expect(heard).not.toHaveBeenCalled();
    expect(await arrivedAfterChoosing(root, container)).toBe("false");
  });
  it("still asks on a plain click and stays put when refused", async () => {
    const { container, root } = await chooser();
    expect(press(container.querySelector("a")!).defaultPrevented).toBe(true);
    expect(heard).toHaveBeenCalledOnce();
    expect(await arrivedAfterChoosing(root, container)).toBe("false");
  });
  it("counts a plain click that was let through as arriving", async () => {
    const { container, root } = await chooser();
    window.removeEventListener("terroir:workspace-navigation", refuse);
    let event!: MouseEvent;
    await act(async () => { event = press(container.querySelector("a")!); });
    expect(event.defaultPrevented).toBe(false);
    expect(await arrivedAfterChoosing(root, container)).toBe("true");
  });
  it.each([["ctrl", { ctrlKey: true }], ["meta", { metaKey: true }]])("is not asked about or stopped on Open available view (%s click)", async (_name, init) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ contexts: [venue, personal] })));
    const { container } = await mount(); await act(async () => container.querySelector("button")!.click());
    const link = container.querySelector("a")!;
    expect(link.textContent).toBe("Open available view");
    expect(press(link, init).defaultPrevented).toBe(false);
    expect(heard).not.toHaveBeenCalled();
    expect(press(link).defaultPrevented).toBe(true);
    expect(heard).toHaveBeenCalledOnce();
  });
  it("asks before the sign-in link and stays put when refused, but leaves a ctrl click alone", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
    const { container } = await mount();
    const link = container.querySelector("a")!;
    expect(link.textContent).toBe("signing in");
    expect(press(link, { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(heard).not.toHaveBeenCalled();
    expect(press(link).defaultPrevented).toBe(true);
    expect(heard).toHaveBeenCalledExactlyOnceWith({ destination: "/pilot" });
  });
  it("does not count a new-tab click as arriving even when nobody is listening", async () => {
    const { container, root } = await chooser();
    window.removeEventListener("terroir:workspace-navigation", refuse);
    expect(press(container.querySelector("a")!, { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(await arrivedAfterChoosing(root, container)).toBe("false");
  });
});
