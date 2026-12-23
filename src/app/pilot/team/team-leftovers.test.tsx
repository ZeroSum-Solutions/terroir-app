import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TeamClient } from "./team-client";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const status = { version: 1, actor: "active", owned: [{ businessId: id(1), businessName: "Synthetic Bistro", venues: [] }], otherAccess: false, accountId: id(90) };
const me = { grantId: id(5), email: "owner@example.test", role: "owner", scope: "business", venueId: null, venueName: null, self: true, disabled: false, grantedAt: "2026-12-22T18:42:00Z" };
const server = { grantId: id(6), email: "server@example.test", role: "server", scope: "venue", venueId: id(2), venueName: "Dining room", self: false, disabled: false, grantedAt: "2026-12-20T18:42:00Z" };
const listed = (members: unknown[]) => ({ version: 1, businessId: id(1), venues: [{ venueId: id(2), venueName: "Dining room" }], members });

let routes: Record<string, (body: unknown) => Response | Promise<Response>> = {};
const roots: Root[] = [];
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const route = routes[`${init?.method ?? "GET"} ${input.split("?")[0]}`];
    return route ? route(init?.body ? JSON.parse(String(init.body)) : undefined) : Response.json({ message: "missing" }, { status: 500 });
  }));
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });
async function settle() { await act(async () => { await new Promise((done) => setTimeout(done, 0)); }); }
const button = (container: Element, text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === text);

describe("a list read before an access change", () => {
  it("does not free the buttons when it arrives together with the change's answer", async () => {
    let answer!: (response: Response) => void, older!: () => void, newer!: () => void;
    routes = {
      "GET /api/pilot/setup": () => Response.json(status),
      "GET /api/pilot/team": () => Response.json(listed([me, server])),
      "POST /api/pilot/team/revoke": () => new Promise<Response>((done) => { answer = done; }),
    };
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container); roots.push(root);
    await act(async () => root.render(<TeamClient />)); await settle(); await settle();
    await act(async () => { button(container, "Remove access")!.click(); });
    await act(async () => { button(container, "Yes, remove access")!.click(); });
    // The window comes back into view while the change is on its way: that read starts before the change is known.
    const first = new Promise<void>((done) => { older = done; });
    routes["GET /api/pilot/team"] = async () => { await first; return Response.json(listed([me, server])); };
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
    await settle();
    // The change is answered and that older list arrives in the same moment, before the new read has started.
    const second = new Promise<void>((done) => { newer = done; });
    routes["GET /api/pilot/team"] = async () => { await second; return Response.json(listed([me])); };
    await act(async () => { answer(Response.json({ version: 1, kind: "team_revoke", businessId: id(1), grantId: id(6), outcome: "revoked" })); older(); });
    await settle();
    expect(container.textContent).toContain("Access removed.");
    expect(button(container, "Give access")!.disabled).toBe(true);
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", { cancelable: true, detail: { destination: "/pilot/count" } })); });
    expect(container.querySelector("[role=alert]")?.textContent).toContain("being read again");
    expect(container.textContent).not.toContain("still being made");
    await act(async () => { newer(); });
    await settle();
    expect(button(container, "Give access")!.disabled).toBe(false);
    expect(container.textContent).not.toContain("server@example.test");
  });
});

const team = () => ({ "GET /api/pilot/setup": () => Response.json(status), "GET /api/pilot/team": () => Response.json(listed([me, server])) });
async function open() {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<TeamClient />)); await settle(); await settle();
  return container;
}

describe("an email that has not been sent", () => {
  it("turns a tab away with the reason in view", async () => {
    routes = team();
    const container = await open();
    const attempt = () => { const event = new CustomEvent("terroir:workspace-navigation", { cancelable: true, detail: { destination: "/pilot/count" } }); window.dispatchEvent(event); return event.defaultPrevented; };
    expect(attempt()).toBe(false);
    const input = container.querySelector("input[type=email]") as HTMLInputElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "half@typed"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    let held = false;
    await act(async () => { held = attempt(); });
    expect(held).toBe(true);
    const words = container.querySelector("[role=alert]");
    expect(words?.textContent).toContain("Give access");
    expect(words?.textContent).toContain("then leave");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });
});

describe("an email whose sending got no answer", () => {
  it("is not called unsent", async () => {
    routes = { ...team(), "POST /api/pilot/team": () => { throw new TypeError("offline"); } };
    const container = await open();
    const input = container.querySelector("input[type=email]") as HTMLInputElement, venue = [...container.querySelectorAll("select")].find((item) => [...item.options].some((option) => option.value === id(2)));
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "new@example.test"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    if (venue) await act(async () => { venue.value = id(2); venue.dispatchEvent(new Event("change", { bubbles: true })); });
    await act(async () => { button(container, "Give access")!.click(); });
    await settle();
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "POST")).toBe(true);
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", { cancelable: true, detail: { destination: "/pilot/count" } })); });
    const said = [...container.querySelectorAll("[role=alert]")].map((item) => item.textContent).join(" | ");
    expect(said).toContain("still on this form");
    expect(said).not.toContain("hasn’t been sent");
  });
});

describe("a change that is refused", () => {
  it("brings the refusal into view, since the button that was pressed is further down the page", async () => {
    routes = { ...team(), "POST /api/pilot/team": () => Response.json({ code: "REFUSED", message: "Not saved." }, { status: 409 }) };
    const container = await open();
    await act(async () => { button(container, "Change access")!.click(); });
    await act(async () => { button(container, "Save access")!.click(); });
    await settle();
    const alert = container.querySelector("[role=alert]");
    expect(alert?.textContent).toContain("Not saved.");
    expect((Element.prototype.scrollIntoView as ReturnType<typeof vi.fn>).mock.contexts).toContain(alert);
  });
});

describe("a refusal that arrives while the page is hidden for an account check", () => {
  it("is brought into view once the page is shown again, not while it can't be seen", async () => {
    let answer!: (response: Response) => void, release!: () => void;
    routes = { ...team(), "POST /api/pilot/team": () => new Promise<Response>((done) => { answer = done; }) };
    const container = await open();
    await act(async () => { button(container, "Change access")!.click(); });
    await act(async () => { button(container, "Save access")!.click(); });
    const seen: boolean[] = [];
    Element.prototype.scrollIntoView = vi.fn(function (this: Element) { if (this.getAttribute("role") === "alert") seen.push(!this.closest("[hidden]")); });
    const gate = new Promise<void>((done) => { release = done; });
    routes["GET /api/pilot/team"] = async () => { await gate; return Response.json(listed([me, server])); };
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
    await act(async () => { answer(Response.json({ code: "REFUSED", message: "Not saved." }, { status: 409 })); });
    await settle();
    expect(seen).toEqual([]);
    await act(async () => { release(); });
    await settle(); await settle();
    expect(container.textContent).toContain("Not saved.");
    expect(seen).toEqual([true]);
  });
});
