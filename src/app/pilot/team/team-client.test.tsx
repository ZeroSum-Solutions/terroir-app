import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { announcePilotSessionChange, requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { READ_LIMIT_MS, READ_TIMEOUT_MESSAGE } from "@/lib/pilot/read-fetch";
import { GlobalAskDrawer } from "../shell/global-ask-drawer";
import { TeamClient } from "./team-client";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const status = { version: 1, actor: "active", owned: [{ businessId: id(1), businessName: "Synthetic Bistro", venues: [] }], otherAccess: false, accountId: id(90) };
const me: Record<string, unknown> = { grantId: id(5), email: "owner@example.test", role: "owner", scope: "business", venueId: null, venueName: null, self: true, disabled: false, grantedAt: "2026-12-22T18:42:00Z" };
const server = { grantId: id(6), email: "server@example.test", role: "server", scope: "venue", venueId: id(2), venueName: "Dining room", self: false, disabled: false, grantedAt: "2026-12-20T18:42:00Z" };
const listed = (members: unknown[]) => ({ version: 1, businessId: id(1), venues: [{ venueId: id(2), venueName: "Dining room" }, { venueId: id(3), venueName: "Bar" }], members });

const posts: { url: string; body: unknown }[] = [];
const gets: string[] = [];
let routes: Record<string, (body: unknown) => Response | Promise<Response>> = {};
const roots: Root[] = [];
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  posts.length = 0;
  gets.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (body) posts.push({ url: input, body });
    else gets.push(input.split("?")[0]);
    const route = routes[`${init?.method ?? "GET"} ${input.split("?")[0]}`];
    return route ? route(body) : Response.json({ message: "missing" }, { status: 500 });
  }));
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});
async function settle() { await act(async () => { await new Promise((done) => setTimeout(done, 0)); }); }
async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(<TeamClient />));
  await settle();
  await settle();
  return container;
}
/** The window came back into view, so the page reads everything again for the same account. */
async function checkAgain() {
  await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
  await settle();
  await settle();
}
function type(element: Element | null, value: string) {
  const input = element as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
const button = (container: Element, text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === text);

/** What someone looking at the page can see and use: nothing inside a hidden part. */
const visible = (container: Element) => { const copy = container.cloneNode(true) as Element; copy.querySelectorAll("[hidden]").forEach((part) => part.remove()); return copy; };
const never = () => new Promise<Response>(() => undefined);

describe("a return to the tab", () => {
  const other = { ...status, accountId: id(91), owned: [{ businessId: id(7), businessName: "Second account's place", venues: [] }] };
  const working = () => ({ "GET /api/pilot/setup": () => Response.json(status), "GET /api/pilot/team": () => Response.json(listed([me, server])) });
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const comeBack = () => act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
  async function openTyping() {
    routes = working();
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container); roots.push(root);
    await act(async () => root.render(<TeamClient />));
    await advance(1);
    await act(async () => type(container.querySelector("input[type=email]"), "half@typed"));
    return container;
  }
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it.each([
    ["the account check never answers", "GET /api/pilot/setup", never, READ_TIMEOUT_MESSAGE],
    ["the account check fails", "GET /api/pilot/setup", () => Response.json({ message: "Setup is busy." }, { status: 503 }), "Setup is busy."],
    ["the list never answers", "GET /api/pilot/team", never, READ_TIMEOUT_MESSAGE],
  ])("hides the list when %s, and gives the same account its typing back", async (_what, route, answer, words) => {
    const container = await openTyping();
    const typed = container.querySelector("input[type=email]") as HTMLInputElement;
    routes[route] = answer;
    await comeBack();
    await advance(READ_LIMIT_MS);
    expect(visible(container).textContent).not.toContain("example.test");
    expect(visible(container).querySelector("[role=alert]")?.textContent).toBe(`${words} Anything you typed is still here.`);
    expect(typed.closest("[hidden][inert]")).not.toBeNull();
    routes = working();
    await act(async () => button(container, "Try again")!.click());
    await advance(1);
    expect(container.querySelector("input[type=email]")).toBe(typed);
    expect(typed.value).toBe("half@typed");
    expect(typed.closest("[hidden], [inert]")).toBeNull();
    expect(visible(container).textContent).toContain("server@example.test");
  });

  it("hides the list the moment someone comes back, before the check answers, and gives the typing and focus back", async () => {
    const container = await openTyping();
    const typed = container.querySelector("input[type=email]") as HTMLInputElement;
    typed.focus();
    let answer: (value: Response) => void = () => undefined;
    routes["GET /api/pilot/setup"] = () => new Promise<Response>((done) => { answer = done; });
    let atOnce: Element | null = null;
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); atOnce = typed.closest("[hidden][inert]"); });
    expect(atOnce).not.toBeNull();
    expect(visible(container).textContent).not.toContain("example.test");
    expect(visible(container).querySelector("[role=status]")?.textContent).toBe("Checking your account…");
    typed.blur(); // a browser takes the focus off what it hides
    // The account alone is not enough: the list has to be read again too.
    let list: (value: Response) => void = () => undefined;
    routes["GET /api/pilot/team"] = () => new Promise<Response>((done) => { list = done; });
    await act(async () => answer(Response.json(status))); await advance(1);
    expect(visible(container).textContent).not.toContain("example.test");
    await act(async () => list(Response.json(listed([me, server])))); await advance(1);
    expect(visible(container).textContent).toContain("server@example.test");
    expect(typed.value).toBe("half@typed");
    expect(document.activeElement).toBe(typed);
  });

  it("lets someone clear what they typed and leave when the check fails, but never while a change is being sent", async () => {
    const leave = () => window.dispatchEvent(new Event("terroir:workspace-navigation", { cancelable: true }));
    const container = await openTyping();
    routes["GET /api/pilot/setup"] = () => Response.json({ message: "Setup is busy." }, { status: 503 });
    await comeBack(); await advance(1);
    expect(leave()).toBe(false);
    await act(async () => button(container, "Clear what I typed")!.click());
    expect(leave()).toBe(true);
    expect(visible(container).textContent).not.toContain("Anything you typed is still here.");
    routes = working(); await act(async () => button(container, "Try again")!.click()); await advance(1);
    const email = container.querySelector("input[type=email]") as HTMLInputElement;
    expect(email.value).toBe("");
    await act(async () => type(email, "new@example.test"));
    routes["POST /api/pilot/team"] = never;
    await act(async () => button(container, "Give access")!.click());
    routes["GET /api/pilot/setup"] = () => Response.json({ message: "Setup is busy." }, { status: 503 });
    await comeBack(); await advance(1);
    await act(async () => button(container, "Clear what I typed")!.click());
    expect(leave()).toBe(false);
  });

  it.each([
    ["another account", other],
    ["the same account with another restaurant", { ...other, accountId: id(90) }],
  ])("drops the earlier list as soon as the server names %s, and when the new list never answers", async (_what, next) => {
    const container = await openTyping();
    routes = { "GET /api/pilot/setup": () => Response.json(next), "GET /api/pilot/team": never };
    await comeBack();
    await advance(1);
    expect(container.textContent).toBe("Loading your team…");
    await advance(READ_LIMIT_MS);
    expect(container.querySelector("[role=alert]")?.textContent).toBe(READ_TIMEOUT_MESSAGE);
    expect(container.textContent).not.toContain("example.test");
    expect(container.querySelector("input")).toBeNull();
  });

  it("keeps the restaurant picker while another of the owner's restaurants loads, without the earlier list", async () => {
    const second = { businessId: id(4), businessName: "Second Table", venues: [] };
    routes = { ...working(), "GET /api/pilot/setup": () => Response.json({ ...status, owned: [...status.owned, second] }) };
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container); roots.push(root);
    await act(async () => root.render(<TeamClient />));
    await advance(1);
    const picker = container.querySelector("select")!;
    routes["GET /api/pilot/team"] = never;
    await act(async () => { picker.value = id(4); picker.dispatchEvent(new Event("change", { bubbles: true })); });
    await advance(1);
    expect(container.querySelector("select")).toBe(picker);
    expect(picker.value).toBe(id(4));
    expect(container.textContent).toContain("Loading your team…");
    expect(container.textContent).not.toContain("example.test");
  });

  it("takes the earlier restaurant's people and forms away the moment another is picked, before anything answers", async () => {
    const second = { businessId: id(4), businessName: "Second Table", venues: [] };
    routes = { ...working(), "GET /api/pilot/setup": () => Response.json({ ...status, owned: [...status.owned, second] }) };
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container); roots.push(root);
    await act(async () => root.render(<TeamClient />));
    await advance(1);
    expect(button(container, "Give access")).toBeDefined();
    expect(button(container, "Remove access")).toBeDefined();
    const picker = container.querySelector("select")!;
    routes["GET /api/pilot/setup"] = never;
    await act(async () => { picker.value = id(4); picker.dispatchEvent(new Event("change", { bubbles: true })); });
    await advance(1);
    expect(picker.value).toBe(id(4));
    expect(container.textContent).not.toContain("example.test");
    for (const name of ["Give access", "Change access", "Remove access"]) expect(button(container, name)).toBeUndefined();
    expect(container.textContent).toContain("Loading your team…");
  });

  it("keeps the restaurant fixed from the moment a change is sent until the list has been read again", async () => {
    const second = { businessId: id(4), businessName: "Second Table", venues: [] };
    routes = { ...working(), "GET /api/pilot/setup": () => Response.json({ ...status, owned: [...status.owned, second] }) };
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container); roots.push(root);
    await act(async () => root.render(<TeamClient />));
    await advance(1);
    const picker = container.querySelector("select")!;
    expect(picker.disabled).toBe(false);
    let sent: (value: Response) => void = () => undefined;
    routes["POST /api/pilot/team"] = () => new Promise<Response>((done) => { sent = done; });
    let list: (value: Response) => void = () => undefined;
    routes["GET /api/pilot/team"] = () => new Promise<Response>((done) => { list = done; });
    await act(async () => type(container.querySelector("input[type=email]"), "new@example.test"));
    expect(picker.disabled).toBe(false);
    await act(async () => button(container, "Give access")!.click());
    expect(picker.disabled).toBe(true);
    await act(async () => sent(Response.json({ version: 1, kind: "team_set_access", businessId: id(1), venueId: id(2), role: "server", grantId: id(8), outcome: "granted" }))); await advance(1);
    expect(container.textContent).toContain("Access given.");
    expect(picker.disabled).toBe(true);
    await act(async () => list(Response.json(listed([me, server])))); await advance(1);
    expect(picker.disabled).toBe(false);
  });

  it("goes back to a restaurant the owner still has when the picked one is taken from them", async () => {
    const second = { businessId: id(4), businessName: "Second Table", venues: [] };
    const both = () => Response.json({ ...status, owned: [...status.owned, second] });
    routes = { ...working(), "GET /api/pilot/setup": both };
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container); roots.push(root);
    await act(async () => root.render(<TeamClient />));
    await advance(1);
    const picker = container.querySelector("select")!;
    routes["GET /api/pilot/team"] = () => Response.json({ ...listed([me]), businessId: id(4) });
    await act(async () => { picker.value = id(4); picker.dispatchEvent(new Event("change", { bubbles: true })); });
    await advance(1);
    expect(container.textContent).toContain("Who has access to Second Table");
    routes = working();
    await comeBack(); await advance(1);
    expect(container.textContent).toContain("Who has access to Synthetic Bistro");
    expect(container.textContent).not.toContain("Loading your team…");
  });

  it("shows nothing of the earlier account when the account check times out and then names another", async () => {
    const container = await openTyping();
    routes = { "GET /api/pilot/setup": never };
    await comeBack();
    await advance(READ_LIMIT_MS);
    expect(visible(container).textContent).not.toContain("example.test");
    routes = { "GET /api/pilot/setup": () => Response.json(other), "GET /api/pilot/team": () => Response.json({ ...listed([{ ...me, email: "second@example.test" }]), businessId: id(7) }) };
    await act(async () => button(container, "Try again")!.click());
    await advance(1);
    expect(container.textContent).toContain("second@example.test (you)");
    expect(container.textContent).not.toContain("server@example.test");
    expect((container.querySelector("input[type=email]") as HTMLInputElement).value).toBe("");
  });
});

describe("team access", () => {
  it("says a list that never answers is taking too long, and tries again when asked", async () => {
    vi.useFakeTimers();
    try {
      routes = { "GET /api/pilot/setup": () => new Promise<Response>(() => undefined) };
      const container = document.createElement("div"); document.body.append(container);
      const root = createRoot(container); roots.push(root);
      await act(async () => root.render(<TeamClient />));
      await act(async () => { await vi.advanceTimersByTimeAsync(READ_LIMIT_MS); });
      expect(container.querySelector("[role=alert]")?.textContent).toBe(READ_TIMEOUT_MESSAGE);
      routes = { "GET /api/pilot/setup": () => Response.json(status), "GET /api/pilot/team": () => Response.json(listed([me, server])) };
      await act(async () => button(container, "Try again")!.click());
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(container.textContent).toContain("owner@example.test (you)");
    } finally { vi.useRealTimers(); }
  });

  it("lists access with venue-style dates and never offers to change your own", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json(status), "GET /api/pilot/team": () => Response.json(listed([me, server])) };
    const container = await mount();
    expect(container.textContent).toContain("owner@example.test (you)");
    expect(container.textContent).toContain("Owner · All venues");
    expect(container.textContent).toContain("Server · Dining room");
    expect(container.textContent).not.toMatch(/2026-12-2\dT/);
    expect(container.textContent).toMatch(/Since (today|yesterday|Dec \d+), \d/);
    const rows = container.querySelectorAll("li");
    expect(rows[0].querySelectorAll("button")).toHaveLength(0);
    expect(rows[1].textContent).toContain("Change access");
  });

  it("gives access with a venue, hides the venue for owners, and shows the neutral refusal", async () => {
    let members = [me];
    routes = {
      "GET /api/pilot/setup": () => Response.json(status),
      "GET /api/pilot/team": () => Response.json(listed(members)),
      "POST /api/pilot/team": (body) => {
        if ((body as { email: string }).email === "nobody@example.test") return Response.json({ code: "TEAM_ACCOUNT_UNAVAILABLE", message: "That email can't be given access." }, { status: 422 });
        members = [me, server];
        return Response.json({ version: 1, kind: "team_set_access", businessId: id(1), venueId: id(3), role: "receiver", grantId: id(6), outcome: "granted" });
      },
    };
    const container = await mount();
    await act(async () => { (container.querySelector("#new-access-owner") as HTMLInputElement).click(); });
    expect(container.querySelector("select")).toBeNull();
    await act(async () => { (container.querySelector("#new-access-receiver") as HTMLInputElement).click(); });
    await act(async () => {
      const select = container.querySelector("select") as HTMLSelectElement;
      select.value = id(3);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => { type(container.querySelector("input[type=email]"), "nobody@example.test"); });
    await act(async () => { button(container, "Give access")!.click(); });
    await settle();
    expect(container.textContent).toContain("That email can't be given access.");
    await act(async () => { type(container.querySelector("input[type=email]"), " server@example.test "); });
    await act(async () => { button(container, "Give access")!.click(); });
    await settle();
    await settle();
    expect(posts.at(-1)).toEqual({ url: "/api/pilot/team", body: { businessId: id(1), venueId: id(3), email: "server@example.test", role: "receiver" } });
    expect(container.textContent).toContain("Access given.");
    expect(container.textContent).toContain("server@example.test");
    expect((container.querySelector("input[type=email]") as HTMLInputElement).value).toBe("");
  });

  it("asks before removing access and keeps the list's buttons busy until it is read again", async () => {
    let members = [me, server];
    let release!: () => void;
    routes = {
      "GET /api/pilot/setup": () => Response.json(status),
      "GET /api/pilot/team": () => Response.json(listed(members)),
      "POST /api/pilot/team/revoke": () => { members = [me]; return Response.json({ version: 1, kind: "team_revoke", businessId: id(1), grantId: id(6), outcome: "revoked" }); },
    };
    const container = await mount();
    await act(async () => { button(container, "Remove access")!.click(); });
    expect(posts).toHaveLength(0);
    expect(container.textContent).toContain("loses this access: Server · Dining room");
    const slow = new Promise<void>((done) => { release = done; });
    routes["GET /api/pilot/team"] = async () => { await slow; return Response.json(listed(members)); };
    await act(async () => { button(container, "Yes, remove access")!.click(); });
    await settle();
    expect(container.textContent).toContain("Access removed.");
    expect(button(container, "Give access")!.disabled).toBe(true);
    await act(async () => { release(); });
    await settle();
    expect(button(container, "Give access")!.disabled).toBe(false);
    expect(posts).toEqual([{ url: "/api/pilot/team/revoke", body: { businessId: id(1), grantId: id(6) } }]);
    expect(container.textContent).toContain("Access removed.");
    expect(container.textContent).not.toContain("server@example.test");
    expect((document.activeElement as HTMLElement).id).toBe("team-list");
  });

  it("starts over for the next account and ignores a late answer meant for the previous one", async () => {
    let account = id(90);
    let answer!: (response: Response) => void;
    routes = {
      "GET /api/pilot/setup": () => Response.json({ ...status, accountId: account }),
      "GET /api/pilot/team": () => Response.json(listed([me])),
      "POST /api/pilot/team": () => new Promise<Response>((done) => { answer = done; }),
    };
    const container = await mount();
    await act(async () => { type(container.querySelector("input[type=email]"), "first@example.test"); });
    await act(async () => { button(container, "Give access")!.click(); });
    account = id(91);
    await act(async () => { announcePilotSessionChange(); });
    await settle();
    await settle();
    expect((container.querySelector("input[type=email]") as HTMLInputElement).value).toBe("");
    expect(button(container, "Give access")!.disabled).toBe(false);
    await act(async () => { type(container.querySelector("input[type=email]"), "second@example.test"); });
    const read = gets.length;
    await act(async () => { answer(Response.json({ version: 1, kind: "team_set_access", businessId: id(1), venueId: id(2), role: "server", grantId: id(6), outcome: "granted" })); });
    await settle();
    expect(container.textContent).not.toContain("Access given.");
    expect(gets.length).toBe(read);
    expect((container.querySelector("input[type=email]") as HTMLInputElement).value).toBe("second@example.test");
  });

  it("lets the page go after a change when the list can't be read again", async () => {
    let signedIn = true;
    routes = {
      "GET /api/pilot/setup": () => signedIn ? Response.json(status) : Response.json({ message: "Sign in again to continue." }, { status: 401 }),
      "GET /api/pilot/team": () => Response.json(listed([me, server])),
      "POST /api/pilot/team/revoke": () => { signedIn = false; return Response.json({ version: 1, kind: "team_revoke", businessId: id(1), grantId: id(6), outcome: "revoked" }); },
    };
    const container = await mount();
    await act(async () => { button(container, "Remove access")!.click(); });
    await act(async () => { button(container, "Yes, remove access")!.click(); });
    await settle();
    await settle();
    expect(container.querySelector("a")?.getAttribute("href")).toBe("/login");
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
  });

  it("turns away a disabled account instead of offering setup", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json({ ...status, actor: "disabled", owned: [] }) };
    const container = await mount();
    expect(container.textContent).toContain("This account is turned off.");
    expect(container.querySelector("a")).toBeNull();
  });

  it("changes a venue access at its own venue, from what the person has now, and names the person on each button", async () => {
    const closed = { ...server, grantId: id(7), email: "closed@example.test", venueId: id(8), venueName: "Old annex" };
    routes = {
      "GET /api/pilot/setup": () => Response.json(status),
      "GET /api/pilot/team": () => Response.json(listed([me, server, closed])),
      "POST /api/pilot/team": () => Response.json({ version: 1, kind: "team_set_access", businessId: id(1), venueId: id(2), role: "receiver", grantId: id(6), outcome: "changed" }),
    };
    const container = await mount();
    const rows = container.querySelectorAll("li");
    expect(rows[2].textContent).toContain("This venue is closed, so this access can only be removed.");
    expect(button(rows[2], "Change access")).toBeUndefined();
    const change = button(rows[1], "Change access")!;
    expect(change.getAttribute("aria-label")).toBe("Change access for server@example.test");
    expect(button(rows[1], "Remove access")!.getAttribute("aria-label")).toBe("Remove access for server@example.test");
    await act(async () => { change.click(); });
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Change access for server@example.test");
    expect(document.activeElement?.tagName).toBe("DIV");
    expect(rows[1].querySelector("select")).toBeNull();
    expect(rows[1].textContent).toContain("At Dining room.");
    expect((rows[1].querySelector(`#member-${id(6)}-server`) as HTMLInputElement).checked).toBe(true);
    await act(async () => { (rows[1].querySelector(`#member-${id(6)}-manager`) as HTMLInputElement).click(); });
    await act(async () => { button(rows[1], "Keep as it is")!.click(); });
    expect(document.activeElement).toBe(button(rows[1], "Change access"));
    await act(async () => { button(rows[1], "Change access")!.click(); });
    expect((rows[1].querySelector(`#member-${id(6)}-server`) as HTMLInputElement).checked).toBe(true);
    await act(async () => { (rows[1].querySelector(`#member-${id(6)}-receiver`) as HTMLInputElement).click(); });
    await act(async () => { button(rows[1], "Save access")!.click(); });
    await settle();
    expect(posts.at(-1)).toEqual({ url: "/api/pilot/team", body: { businessId: id(1), venueId: id(2), email: "server@example.test", role: "receiver" } });
    expect(document.activeElement).toBe(button(rows[1], "Change access"));
  });

  it("asks for the venue again when the chosen one closes, instead of picking another", async () => {
    const wide = { ...server, scope: "business", venueId: null, venueName: null, role: "manager" };
    let venues = [{ venueId: id(2), venueName: "Dining room" }, { venueId: id(3), venueName: "Bar" }];
    routes = {
      "GET /api/pilot/setup": () => Response.json(status),
      "GET /api/pilot/team": () => Response.json({ ...listed([me, wide]), venues }),
      "POST /api/pilot/team": () => Response.json({ version: 1, kind: "team_set_access", businessId: id(1), venueId: id(3), role: "manager", grantId: id(6), outcome: "changed" }),
    };
    const container = await mount();
    const row = container.querySelectorAll("li")[1];
    await act(async () => { button(row, "Change access")!.click(); });
    await act(async () => { type(container.querySelector("input[type=email]"), "new@example.test"); });
    venues = [venues[1]];
    await checkAgain();
    expect(button(row, "Save access")!.disabled).toBe(true);
    expect((row.querySelector("select") as HTMLSelectElement).selectedOptions[0].textContent).toBe("Choose a venue");
    await act(async () => { button(container, "Give access")!.click(); });
    await settle();
    expect(container.textContent).toContain("Choose the venue they work at.");
    expect(posts).toHaveLength(0);
    await act(async () => {
      const select = row.querySelector("select") as HTMLSelectElement;
      select.value = id(3);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => { button(row, "Save access")!.click(); });
    await settle();
    expect(posts.at(-1)?.body).toMatchObject({ venueId: id(3), role: "manager" });
  });

  it("closes the form when the person's own venue closes, so access never lands at another venue", async () => {
    let venues = [{ venueId: id(2), venueName: "Dining room" }, { venueId: id(3), venueName: "Bar" }];
    routes = {
      "GET /api/pilot/setup": () => Response.json(status),
      "GET /api/pilot/team": () => Response.json({ ...listed([me, server]), venues }),
    };
    const container = await mount();
    const row = container.querySelectorAll("li")[1];
    await act(async () => { button(row, "Change access")!.click(); });
    venues = [venues[1]];
    await checkAgain();
    expect(button(row, "Save access")).toBeUndefined();
    expect(row.textContent).toContain("This venue is closed, so this access can only be removed.");
    expect(document.activeElement).toBe(button(row, "Remove access"));
    venues = [{ venueId: id(2), venueName: "Dining room" }, ...venues];
    await checkAgain();
    expect(button(row, "Save access")).toBeUndefined();
    expect(posts).toHaveLength(0);
  });

  it("leaves focus where the owner moved it while the list was read again", async () => {
    let release!: () => void;
    routes = {
      "GET /api/pilot/setup": () => Response.json(status),
      "GET /api/pilot/team": () => Response.json(listed([me, server])),
      "POST /api/pilot/team": () => Response.json({ version: 1, kind: "team_set_access", businessId: id(1), venueId: id(2), role: "server", grantId: id(6), outcome: "unchanged" }),
    };
    const container = await mount();
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    const row = container.querySelectorAll("li")[1];
    await act(async () => { button(row, "Change access")!.click(); });
    const slow = new Promise<void>((done) => { release = done; });
    routes["GET /api/pilot/team"] = async () => { await slow; return Response.json(listed([me, server])); };
    await act(async () => { button(row, "Save access")!.click(); });
    await settle();
    elsewhere.focus();
    await act(async () => { release(); });
    await settle();
    expect(button(row, "Change access")!.disabled).toBe(false);
    expect(document.activeElement).toBe(elsewhere);
  });

  it("moves focus to the list when a change replaces the person's row", async () => {
    let members: unknown[] = [me, server];
    routes = {
      "GET /api/pilot/setup": () => Response.json(status),
      "GET /api/pilot/team": () => Response.json(listed(members)),
      "POST /api/pilot/team": () => {
        members = [me, { ...server, grantId: id(7), role: "owner", scope: "business", venueId: null, venueName: null }];
        return Response.json({ version: 1, kind: "team_set_access", businessId: id(1), venueId: null, role: "owner", grantId: id(7), outcome: "changed" });
      },
    };
    const container = await mount();
    const row = container.querySelectorAll("li")[1];
    await act(async () => { button(row, "Change access")!.click(); });
    await act(async () => { (row.querySelector(`#member-${id(6)}-owner`) as HTMLInputElement).click(); });
    await act(async () => { button(row, "Save access")!.click(); });
    await settle();
    await settle();
    expect(container.textContent).toContain("Owner · All venues");
    expect((document.activeElement as HTMLElement).id).toBe("team-list");
  });

  it("stays busy until the list is read after the change, even when a check finished while it was sent", async () => {
    let answer!: (response: Response) => void;
    let release!: () => void;
    routes = {
      "GET /api/pilot/setup": () => Response.json(status),
      "GET /api/pilot/team": () => Response.json(listed([me, server])),
      "POST /api/pilot/team/revoke": () => new Promise<Response>((done) => { answer = done; }),
    };
    const container = await mount();
    await act(async () => { button(container, "Remove access")!.click(); });
    await act(async () => { button(container, "Yes, remove access")!.click(); });
    await checkAgain();
    const slow = new Promise<void>((done) => { release = done; });
    routes["GET /api/pilot/team"] = async () => { await slow; return Response.json(listed([me])); };
    await act(async () => { answer(Response.json({ version: 1, kind: "team_revoke", businessId: id(1), grantId: id(6), outcome: "revoked" })); });
    await settle();
    expect(container.textContent).toContain("Access removed.");
    expect(button(container, "Give access")!.disabled).toBe(true);
    await act(async () => { release(); });
    await settle();
    expect(button(container, "Give access")!.disabled).toBe(false);
  });

  it("lets an owner of two restaurants choose whose team to manage", async () => {
    const two = { ...status, owned: [...status.owned, { businessId: id(4), businessName: "Second Table", venues: [] }] };
    routes = {
      "GET /api/pilot/setup": () => Response.json(two),
      "GET /api/pilot/team": () => Response.json(listed([me])),
    };
    const container = await mount();
    expect(container.textContent).toContain("Who has access to Synthetic Bistro");
    let release!: () => void;
    const slow = new Promise<void>((done) => { release = done; });
    routes["GET /api/pilot/team"] = async () => { await slow; return Response.json({ ...listed([me]), businessId: id(4) }); };
    await act(async () => {
      const select = container.querySelector("select") as HTMLSelectElement;
      select.value = id(4);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    expect((container.querySelector("select") as HTMLSelectElement).value).toBe(id(4));
    await act(async () => { release(); });
    await settle();
    await settle();
    expect(container.textContent).toContain("Who has access to Second Table");
  });

  it("sends an account without a restaurant to setup", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json({ ...status, owned: [] }) };
    const container = await mount();
    expect(container.querySelector("a")?.getAttribute("href")).toBe("/pilot/setup");
  });
  it("sends someone who works for another owner back to their venue, not to setup", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json({ ...status, owned: [], otherAccess: true }) };
    const container = await mount();
    expect([...container.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual(["/pilot"]);
    expect(container.textContent).toContain("Only the restaurant’s owner can change who has access");
  });
});

describe("leaving the Team page without dropping what was typed", () => {
  const heard = vi.fn();
  const keep = (event: Event) => { heard((event as CustomEvent).detail); event.preventDefault(); };
  beforeEach(() => { heard.mockReset(); });
  afterEach(() => window.removeEventListener("terroir:workspace-navigation", keep));
  const press = (link: Element, init: MouseEventInit = {}) => { const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init }); link.dispatchEvent(event); return event; };

  it.each([
    ["Set up your restaurant", { owned: [] }, "/pilot/setup"],
    ["Back to your venue", { owned: [], otherAccess: true }, "/pilot"],
  ])("asks before %s, and a new-tab click is left alone", async (_name, change, href) => {
    routes = { "GET /api/pilot/setup": () => Response.json({ ...status, ...change }) };
    const container = await mount();
    const link = container.querySelector(`a[href="${href}"]`)!;
    window.addEventListener("terroir:workspace-navigation", keep);
    expect(press(link, { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(heard).not.toHaveBeenCalled();
    expect(press(link).defaultPrevented).toBe(true);
    expect(heard).toHaveBeenCalledExactlyOnceWith({ destination: href });
  });

  describe("the restaurant picker", () => {
    beforeEach(() => history.replaceState(null, "", "/pilot/team"));
    afterEach(() => history.replaceState(null, "", "/"));
    const second = { businessId: id(4), businessName: "Second Table", venues: [] };
    const secondList = { ...listed([me]), businessId: id(4) };
    async function twoRestaurants() {
      routes = {
        "GET /api/pilot/setup": () => Response.json({ ...status, owned: [...status.owned, second] }),
        "GET /api/pilot/team": () => Response.json(listed([me, server])),
      };
      const container = await mount();
      const picker = container.querySelector("select")!;
      return { container, picker };
    }
    const pick = async (picker: HTMLSelectElement, value: string) => {
      await act(async () => { picker.value = value; picker.dispatchEvent(new Event("change", { bubbles: true })); });
      await settle();
    };

    it("stays on the old restaurant and keeps the typed address while the form's own guard refuses", async () => {
      const { container, picker } = await twoRestaurants();
      await act(async () => type(container.querySelector("input[type=email]"), "half@typed"));
      // Only watches. The refusal comes from the form's real guard, so this fails if that guard stops refusing.
      const watch = (event: Event) => heard((event as CustomEvent).detail);
      window.addEventListener("terroir:workspace-navigation", watch);
      try { await pick(picker, id(4)); } finally { window.removeEventListener("terroir:workspace-navigation", watch); }
      expect(heard).toHaveBeenCalledExactlyOnceWith({ destination: "/pilot/team" });
      expect(container.querySelector("select")).toBe(picker);
      expect(picker.value).toBe(id(1));
      expect((container.querySelector("input[type=email]") as HTMLInputElement).value).toBe("half@typed");
      expect(container.querySelector("[role=alert]")?.textContent).toContain("An email address is still on this form");
    });

    it("asks about the page the person is on, so the real Ask drawer with a question typed lets a scoped page switch", async () => {
      const here = (venueId: string) => `/pilot/team?businessId=${id(1)}&venueId=${venueId}`;
      history.pushState(null, "", here(id(2)));
      const ctx = (venueId: string, venueName: string) => ({ kind: "business" as const, tenantId: id(1), tenantName: "Synthetic Bistro", venueId, venueName, capabilities: { receive: true, correct: true, service: true, count: true, collection: false } });
      const current = ctx(id(2), "Dining room");
      const { picker } = await twoRestaurants();
      routes["GET /api/pilot/team"] = () => Response.json(secondList);
      const shell = document.createElement("div"); document.body.append(shell);
      const shellRoot = createRoot(shell); roots.push(shellRoot);
      await act(async () => shellRoot.render(<GlobalAskDrawer pathname="/pilot/team" contexts={[current, ctx(id(3), "Bar")]} current={current} sessionRevision={0} />));
      await act(async () => { shell.querySelector<HTMLButtonElement>('[data-testid="global-ask-trigger"]')!.click(); });
      const box = shell.querySelector<HTMLInputElement>('input[placeholder^="Ask about"]')!;
      await act(async () => type(box, "Where is the Reserve?"));
      // The real drawer holds a move to another venue's page, so it is the page-and-search destination that lets this one through.
      expect(requestWorkspaceNavigation(here(id(3)))).toBe(false);
      await pick(picker, id(4));
      expect(picker.value).toBe(id(4));
      expect(box.value).toBe("Where is the Reserve?");
    });

    it("switches once nothing is typed", async () => {
      const { container, picker } = await twoRestaurants();
      routes["GET /api/pilot/team"] = () => Response.json(secondList);
      const asked = vi.fn();
      const watch = (event: Event) => asked((event as CustomEvent).detail);
      window.addEventListener("terroir:workspace-navigation", watch);
      try { await pick(picker, id(4)); } finally { window.removeEventListener("terroir:workspace-navigation", watch); }
      expect(asked).toHaveBeenCalledExactlyOnceWith({ destination: "/pilot/team" });
      expect(picker.value).toBe(id(4));
      expect(container.textContent).toContain("Second Table");
    });
  });
});
