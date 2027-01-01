import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }), useSearchParams: () => new URLSearchParams("") }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
const { PilotClient } = await import("./pilot-client");
const roots: Root[] = [];
const email = "synthetic@restaurant.test";
beforeEach(() => { (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; push.mockClear(); });
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

/** The page opens signed out; the sign-in request then answers with `session`. */
async function mountSignedOut(session: () => Promise<Response>, workspaces: () => Response = () => new Response(null, { status: 401 })) {
  const fetch = vi.fn((url: string) => url === "/api/pilot/workspaces" ? Promise.resolve(workspaces()) : session());
  vi.stubGlobal("fetch", fetch);
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<PilotClient />));
  return { container, fetch };
}
const field = (container: HTMLElement, name: string) => container.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
async function signIn(container: HTMLElement) {
  field(container, "email").value = email; field(container, "password").value = "private-password";
  await act(async () => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
}

it("offers someone without an account joining and a look round, and sends staff to the account their restaurant gives them", async () => {
  const { container } = await mountSignedOut(() => Promise.reject(new TypeError("offline")));
  expect([...container.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")])).toEqual([["Join Terroir", "/pilot/people/join"], ["Explore wines", "/pilot/wines"]]);
  expect(container.textContent).toContain("For work, use the account your restaurant gives you.");
});

it("sends a member who has not finished joining there, and not to a restaurant's owner", async () => {
  const { container } = await mountSignedOut(() => Promise.reject(new TypeError("offline")), () => Response.json({ member: true, contexts: [] }));
  expect(container.querySelector("h1")?.textContent).toBe("Finish joining Terroir");
  expect(container.querySelector("a")?.getAttribute("href")).toBe("/pilot/people/join");
  expect(container.textContent).not.toContain("wine list");
});

describe("pilot sign-in failures", () => {
  it.each([
    [429, "Too many sign-in attempts"],
    [503, "Check your connection"],
    [403, "address can't be used to sign in"],
    [401, "match an account"],
  ])("keeps the form and the email, clears the password and says why for status %i", async (status, text) => {
    const { container } = await mountSignedOut(() => Promise.resolve(Response.json({}, { status })));
    await signIn(container);
    expect(container.querySelector("form")).not.toBeNull();
    expect(container.textContent).not.toContain("venues are temporarily unavailable");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(text);
    expect(field(container, "email").value).toBe(email);
    expect(field(container, "password").value).toBe("");
  });

  it("keeps the form and the email when the request itself fails", async () => {
    const { container } = await mountSignedOut(() => Promise.reject(new TypeError("offline")));
    await signIn(container);
    expect(container.textContent).not.toContain("venues are temporarily unavailable");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Check your connection");
    expect(field(container, "email").value).toBe(email);
    expect(field(container, "password").value).toBe("");
  });

  it("keeps a typed email when the tab is only returned to", async () => {
    const { container, fetch } = await mountSignedOut(() => Promise.resolve(Response.json({}, { status: 503 })));
    field(container, "email").value = email;
    const form = container.querySelector("form");
    await act(async () => requestPilotVisibilityCheck());
    expect(container.querySelector("form")).toBe(form);
    expect(field(container, "email").value).toBe(email);
    expect(fetch.mock.calls.filter(([url]) => url === "/api/pilot/workspaces")).toHaveLength(2);
  });

  it.each([500, 503])("keeps the form and a typed email when the background read answers %i on return to the tab", async (status) => {
    let answer = new Response(null, { status: 401 });
    const { container, fetch } = await mountSignedOut(() => Promise.resolve(Response.json({})), () => answer);
    field(container, "email").value = email;
    const form = container.querySelector("form");
    answer = new Response(null, { status });
    await act(async () => { requestPilotVisibilityCheck(); });
    expect(container.querySelector("form")).toBe(form);
    expect(field(container, "email").value).toBe(email);
    expect(container.textContent).not.toContain("venues are temporarily unavailable");
    expect(fetch.mock.calls.filter(([url]) => url === "/api/pilot/workspaces")).toHaveLength(2);
  });

  it("leaves the form once another tab has signed in and this one is returned to", async () => {
    let answer = new Response(null, { status: 401 });
    const { container } = await mountSignedOut(() => Promise.resolve(Response.json({})), () => answer);
    answer = Response.json({ contexts: [] });
    await act(async () => { requestPilotVisibilityCheck(); });
    expect(container.querySelector("form")).toBeNull();
    expect(container.textContent).toContain("No venue is assigned");
  });
  /** The sign-in page's reads answer from `reads`, in the order they were sent; the sign-in POST answers from `session`. */
  async function mountDeferred(session: () => Promise<Response> = () => Promise.resolve(Response.json({ authenticated: true }))) {
    const reads: Array<(response: Response | Error) => void> = [];
    const fetch = vi.fn((url: string, init?: RequestInit) => url === "/api/pilot/workspaces"
      ? new Promise<Response>((resolve, reject) => { reads.push((r) => r instanceof Error ? reject(r) : resolve(r)); init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))); })
      : session());
    vi.stubGlobal("fetch", fetch);
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container); roots.push(root);
    await act(async () => root.render(<PilotClient />));
    await act(async () => reads[0]!(new Response(null, { status: 401 })));
    return { container, reads, fetch };
  }

  it("ignores a slow silent check once a newer one has answered signed out", async () => {
    const { container, reads } = await mountDeferred();
    field(container, "email").value = email;
    await act(async () => { requestPilotVisibilityCheck(); });
    await act(async () => { requestPilotVisibilityCheck(); });
    expect(reads).toHaveLength(3);
    await act(async () => reads[2]!(new Response(null, { status: 401 })));
    await act(async () => reads[1]!(Response.json({ contexts: [] })));
    expect(container.querySelector("form")).not.toBeNull();
    expect(field(container, "email").value).toBe(email);
    expect(reads).toHaveLength(3);
  });

  it("does not check the session while a sign-in is in flight, so the person still lands on the start page", async () => {
    let finish!: (response: Response) => void;
    const { container, reads, fetch } = await mountDeferred(() => new Promise<Response>((resolve) => { finish = resolve; }));
    await signIn(container);
    await act(async () => { requestPilotVisibilityCheck(); });
    expect(fetch.mock.calls.filter(([url]) => url === "/api/pilot/workspaces")).toHaveLength(1);
    expect(reads).toHaveLength(1);
    await act(async () => finish(Response.json({ authenticated: true })));
    expect(push).toHaveBeenCalledWith("/pilot/start");
  });

  it("lets an older sign-in that ends late change nothing about the one sent after it", async () => {
    const answers: Array<(response: Response) => void> = [];
    const { container, reads } = await mountDeferred(() => new Promise<Response>((resolve) => { answers.push(resolve); }));
    await signIn(container);
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await act(async () => reads[1]!(new Response(null, { status: 401 })));
    await act(async () => { requestPilotVisibilityCheck(); });
    expect(reads).toHaveLength(3);
    await act(async () => reads[2]!(new Response(null, { status: 401 })));
    await signIn(container);
    await act(async () => answers[0]!(Response.json({}, { status: 503 })));
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    await act(async () => { requestPilotVisibilityCheck(); });
    expect(reads).toHaveLength(3);
    await act(async () => answers[1]!(Response.json({ authenticated: true })));
    expect(push).toHaveBeenCalledWith("/pilot/start");
  });

  it("leaves the form when the silent check finds someone signed in without a venue", async () => {
    const { container, reads } = await mountDeferred();
    field(container, "email").value = email;
    await act(async () => { requestPilotVisibilityCheck(); });
    await act(async () => reads[1]!(new Response(null, { status: 403 })));
    await act(async () => reads[2]!(new Response(null, { status: 403 })));
    expect(container.querySelector("form")).toBeNull();
    expect(container.textContent).toContain("No venue is assigned");
  });

  it("keeps the form and a typed email when the silent check fails to send", async () => {
    const { container, reads } = await mountDeferred();
    field(container, "email").value = email;
    const form = container.querySelector("form");
    await act(async () => { requestPilotVisibilityCheck(); });
    await act(async () => reads[1]!(new TypeError("offline")));
    expect(container.querySelector("form")).toBe(form);
    expect(field(container, "email").value).toBe(email);
  });
});
