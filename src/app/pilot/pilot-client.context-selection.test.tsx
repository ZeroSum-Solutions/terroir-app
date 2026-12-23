import { act, createElement, useSyncExternalStore, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { announcePilotSessionChange } from "@/lib/pilot/navigation-events";
import { PERSONA_STORAGE_KEY } from "@/domains/personas/preferences";
import type { WorkspaceContext } from "@/domains/personas/workspace-context";
const { push, address } = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const address = { query: "", listen: (heard: () => void) => { listeners.add(heard); return () => { listeners.delete(heard); }; }, go: (href: string) => { address.query = href.split("?")[1] ?? ""; for (const heard of listeners) heard(); } };
  return { address, push: vi.fn((href: string) => { if (href.startsWith("/pilot?")) address.go(href); }) };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }), useSearchParams: () => new URLSearchParams(useSyncExternalStore(address.listen, () => address.query)) }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("./home/recovery-overview", () => ({ RecoveryOverview: () => <p>Read-only recovery</p> }));
const { PilotClient } = await import("./pilot-client");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const personal: WorkspaceContext = { kind: "personal", tenantId: id(1), tenantName: "Private cellar", venueId: null, capabilities: { collection: true, service: false, receive: false, correct: false, count: false } };
const venue: WorkspaceContext = { kind: "business", tenantId: id(2), tenantName: "Business", venueId: id(3), venueName: "Dining room", capabilities: { collection: false, service: true, receive: true, correct: false, count: false } };
const roots: Root[] = [];
beforeEach(() => { (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear(); push.mockClear(); address.query = ""; });
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); localStorage.clear(); });
async function mount() { const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root); await act(async () => root.render(<PilotClient />)); return container; }
const ready = (contexts: WorkspaceContext[]) => Response.json({ contexts });
const button = (container: HTMLElement, text: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find(node => node.textContent === text)!;
function deferred() { let resolve!: (r: Response) => void; const promise = new Promise<Response>(done => { resolve = done; }); return { resolve, promise }; }

describe("capability-aware pilot home", () => {
  it("opens personal collection without asking for a venue catalog", async () => {
    const fetch = vi.fn().mockResolvedValue(ready([personal])); vi.stubGlobal("fetch", fetch);
    const container = await mount(); expect(container.textContent).toContain("Private cellar");
    expect(container.querySelector<HTMLAnchorElement>('a[href^="/pilot/collection"]')?.href).toContain(`tenantId=${personal.tenantId}`);
    expect(container.querySelector('a[href^="/pilot/receiving"]')).toBeNull(); expect(fetch.mock.calls[0][0]).toBe("/api/pilot/workspaces");
  });
  it("requires a choice for multiple authorized workspaces and preserves scope links", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ready([venue, personal]))); const container = await mount();
    expect(container.textContent).toContain("Where are you working?"); expect(container.querySelector('a[href^="/pilot/service"]')).toBeNull();
    await act(async () => button(container, "Dining room · Business").click());
    const href = container.querySelector<HTMLAnchorElement>('a[href^="/pilot/receiving"]')!.href;
    expect(href).toContain(`businessId=${venue.tenantId}`); expect(href).toContain(`venueId=${venue.venueId}`);
    expect(document.activeElement?.textContent).toBe("Dining room");
    expect(document.activeElement?.classList.contains("focus-ring")).toBe(true); expect(document.activeElement?.className).not.toContain("outline-none");
  });
  it("puts the chosen workspace in the address, where the header reads it, and follows a switch made there", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ready([venue, personal]))); const container = await mount();
    await act(async () => button(container, "Dining room · Business").click());
    expect(push).toHaveBeenCalledExactlyOnceWith(`/pilot?businessId=${venue.tenantId}&venueId=${venue.venueId}`);
    await act(async () => address.go(`/pilot?tenantId=${personal.tenantId}`));
    expect(container.querySelector("h1")?.textContent).toBe("Private cellar"); expect(container.querySelector('a[href^="/pilot/service"]')).toBeNull();
  });
  it("names the business beside the venue, so two dining rooms can be told apart", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ready([venue]))); const container = await mount();
    expect(container.querySelector("h1")?.textContent).toBe("Dining room"); expect(container.querySelector("h1 + p")?.textContent).toBe("Business");
    const hover = container.innerHTML.match(/[^\s"]*hover:translate-x-2/g) ?? [];
    expect(hover.length).toBeGreaterThan(0); expect(hover.every((name) => name.startsWith("motion-safe:"))).toBe(true);
  });
  it("never grants a denied capability through presentation preferences", async () => {
    localStorage.setItem(PERSONA_STORAGE_KEY, JSON.stringify({ version: 1, mode: "service", serviceRole: "owner", goal: "reconcile" }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ready([venue]))); const container = await mount();
    expect(container.querySelector('a[href^="/pilot/count"]')).toBeNull(); expect(container.querySelector('a[href^="/pilot/collection"]')).toBeNull();
    expect(container.querySelector('a[href^="/pilot/discovery"]')).not.toBeNull();
  });
  it("does not steal focus on the initial read", async () => { vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ready([personal]))); await mount(); expect(document.activeElement).toBe(document.body); });
  it("clears old destinations as soon as a session changes and rejects late prior responses", async () => {
    const old = deferred(); const current = deferred(); vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise));
    const container = await mount(); await act(async () => { announcePilotSessionChange(); old.resolve(ready([venue])); });
    expect(container.querySelector('a[href^="/pilot/service"]')).toBeNull();
    await act(async () => current.resolve(ready([personal]))); expect(container.textContent).toContain("Private cellar"); expect(container.textContent).not.toContain("Dining room");
  });
  it("invalidates a loaded home during session change", async () => {
    const next = deferred(); vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(ready([personal])).mockReturnValueOnce(next.promise)); const container = await mount();
    await act(async () => announcePilotSessionChange()); expect(container.querySelector('a[href^="/pilot/collection"]')).toBeNull();
    await act(async () => next.resolve(new Response(null, { status: 401 }))); expect(container.querySelector("#pilot-email")).not.toBeNull();
  });
  it("guards navigation without changing the workspace", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ready([venue, personal]))); const container = await mount();
    const guard = (event: Event) => event.preventDefault(); window.addEventListener("terroir:workspace-navigation", guard);
    try { await act(async () => button(container, "Dining room · Business").click()); expect(container.textContent).toContain("Where are you working?"); } finally { window.removeEventListener("terroir:workspace-navigation", guard); }
  });
  it("signs out, clears private destinations and leaves for the sign-in page", async () => {
    const leave = vi.spyOn(window.location, "assign").mockImplementation(() => {});
    const fetch = vi.fn().mockResolvedValueOnce(ready([personal])).mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(new Response(null, { status: 401 })); vi.stubGlobal("fetch", fetch);
    const container = await mount(); await act(async () => button(container, "Sign out").click());
    expect(fetch.mock.calls[1]).toEqual(["/api/pilot/session", expect.objectContaining({ method: "DELETE" })]); expect(container.querySelector('a[href^="/pilot/collection"]')).toBeNull(); expect(container.querySelector("#pilot-email")).not.toBeNull();
    expect(leave).toHaveBeenCalledExactlyOnceWith("/login"); leave.mockRestore();
  });
  it("neither leaves nor tells other tabs when someone else signed in while the sign-out ran, and asks who is here", async () => {
    const leave = vi.spyOn(window.location, "assign").mockImplementation(() => {});
    const logout = deferred(); const fetch = vi.fn().mockResolvedValueOnce(ready([personal])).mockReturnValueOnce(logout.promise).mockResolvedValueOnce(ready([personal])).mockResolvedValueOnce(new Response(null, { status: 401 })); vi.stubGlobal("fetch", fetch);
    const container = await mount(); await act(async () => button(container, "Sign out").click());
    await act(async () => announcePilotSessionChange()); expect(container.querySelector('a[href^="/pilot/collection"]')).not.toBeNull();
    await act(async () => logout.resolve(new Response(null, { status: 204 })));
    expect(fetch).toHaveBeenCalledTimes(4); expect(container.querySelector('a[href^="/pilot/collection"]')).toBeNull(); expect(container.querySelector("#pilot-email")).not.toBeNull();
    expect(leave).not.toHaveBeenCalled(); leave.mockRestore();
  });
  it("says the person is still signed in when sign-out fails, and goes back to the home page", async () => {
    const leave = vi.spyOn(window.location, "assign").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(ready([personal])).mockResolvedValueOnce(Response.json({ message: "down" }, { status: 503 })).mockResolvedValueOnce(ready([personal])));
    const container = await mount(); await act(async () => button(container, "Sign out").click());
    expect(document.activeElement?.textContent).toBe("Sign-out didn’t finish"); expect(container.querySelector('[role="alert"]')?.textContent).toContain("you're still signed in on this device");
    expect(leave).not.toHaveBeenCalled();
    await act(async () => button(container, "Go back").click()); expect(container.textContent).toContain("Private cellar");
    leave.mockRestore();
  });
  it("does not tell the next person about the previous person's failed sign-out", async () => {
    const logout = deferred();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(ready([personal])).mockReturnValueOnce(logout.promise).mockImplementation(async () => ready([venue])));
    const container = await mount(); await act(async () => button(container, "Sign out").click());
    await act(async () => announcePilotSessionChange()); await act(async () => logout.resolve(new Response(null, { status: 503 })));
    expect(container.textContent).toContain("Dining room"); expect(container.textContent).not.toContain("still signed in");
  });
  it("frees the button for the next person, and the earlier answer never takes their own busy state", async () => {
    const replies: ((response: Response) => void)[] = [];
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => init?.method === "DELETE" ? new Promise<Response>((resolve) => { replies.push(resolve); }) : Promise.resolve(ready([venue]))));
    const container = await mount(); const press = () => button(container, "Sign out");
    await act(async () => press().click()); expect(press().disabled).toBe(true);
    await act(async () => announcePilotSessionChange()); expect(press().disabled).toBe(false);
    await act(async () => press().click()); await act(async () => replies[0](new Response(null, { status: 503 })));
    // The page asks again who is here, and that read waits for their own sign-out: nothing to press meanwhile.
    expect(press()).toBeUndefined(); expect(container.textContent).toContain("Opening your wine…");
    await act(async () => replies[1](new Response(null, { status: 503 })));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("still signed in");
  });
  it("sends nothing when an open screen refuses the sign-out", async () => {
    const fetch = vi.fn().mockResolvedValue(ready([personal])); vi.stubGlobal("fetch", fetch); const container = await mount();
    const guard = (event: Event) => event.preventDefault(); window.addEventListener("terroir:workspace-navigation", guard);
    try { await act(async () => button(container, "Sign out").click()); expect(fetch).toHaveBeenCalledOnce(); expect(container.querySelector('[role="alert"]')?.textContent).toContain("isn't saved"); } finally { window.removeEventListener("terroir:workspace-navigation", guard); }
  });
  it("broadcasts successful sign-in after a newer signed-out read without stale navigation", async () => {
    const login = deferred(); const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 })).mockReturnValueOnce(login.promise).mockResolvedValueOnce(new Response(null, { status: 401 })).mockResolvedValueOnce(ready([personal])); vi.stubGlobal("fetch", fetch);
    const container = await mount(); container.querySelector<HTMLInputElement>("#pilot-email")!.value = "synthetic@example.com"; container.querySelector<HTMLInputElement>("#pilot-password")!.value = "test";
    await act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await act(async () => announcePilotSessionChange()); await act(async () => login.resolve(Response.json({ authenticated: true })));
    expect(fetch).toHaveBeenCalledTimes(4); expect(container.textContent).toContain("Private cellar"); expect(push).not.toHaveBeenCalled();
  });
  it("keeps the existing sign-in and onboarding entry", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 })).mockResolvedValueOnce(Response.json({ authenticated: true })).mockResolvedValueOnce(ready([personal]))); const container = await mount();
    const email = container.querySelector<HTMLInputElement>("#pilot-email")!; const password = container.querySelector<HTMLInputElement>("#pilot-password")!; email.value = "synthetic@example.com"; password.value = "test";
    await act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(push).toHaveBeenCalledWith("/pilot/start"); expect(password.value).toBe("");
  });
  it("posts the form and refuses redirects, caches and an answer that does not confirm sign-in", async () => {
    for (const answer of [{}, { authenticated: "true" }, null]) {
      const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 })).mockResolvedValueOnce(Response.json(answer)); vi.stubGlobal("fetch", fetch);
      const container = await mount(); const form = container.querySelector("form")!; expect(form.getAttribute("method")).toBe("post");
      container.querySelector<HTMLInputElement>("#pilot-email")!.value = "synthetic@example.com"; container.querySelector<HTMLInputElement>("#pilot-password")!.value = "test";
      await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
      expect(fetch.mock.calls[1][1]).toMatchObject({ method: "POST", cache: "no-store", redirect: "error" });
      expect(fetch).toHaveBeenCalledTimes(2); expect(push).not.toHaveBeenCalled();
    }
  });
  it("does not render malformed, revoked or absent workspace data", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ contexts: [{ ...personal, tenantId: "bad" }] })).mockResolvedValueOnce(ready([]))); const container = await mount();
    expect(container.textContent).toContain("temporarily unavailable"); await act(async () => button(container, "Try again").click()); expect(container.textContent).toContain("No venue is assigned to you yet");
  });
});
