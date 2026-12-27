import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { announcePilotSessionChange, requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { READ_LIMIT_MS, READ_TIMEOUT_MESSAGE } from "@/lib/pilot/read-fetch";
import { nextStepsPlan } from "./next-steps-plan";
import { SetupClient } from "./setup-client";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const venue = { venueId: id(2), venueName: "Dining room", places: ["Cellar"], listedWines: 0 };
const owned = { version: 1, actor: "active", owned: [{ businessId: id(1), businessName: "Synthetic Bistro", venues: [venue] }], otherAccess: false, accountId: id(90) };
const empty = { version: 1, actor: "none", owned: [], otherAccess: false, accountId: id(90) };
const context = { kind: "business", tenantId: id(1), tenantName: "Synthetic Bistro", venueId: id(2), venueName: "Dining room", capabilities: { receive: true, correct: true, service: true, count: true, collection: false } };
const created = { version: 1, kind: "create_restaurant", businessId: id(1), businessName: "Synthetic Bistro", venueId: id(2), venueName: "Dining room", places: [{ placeId: id(3), name: "Cellar" }], replayed: false };

type Call = { url: string; body: unknown };
const calls: Call[] = [];
let routes: Record<string, (body: unknown) => Response | Promise<Response>> = {};
const roots: Root[] = [];

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  calls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url: input, body });
    const route = routes[`${init?.method ?? "GET"} ${input}`];
    return route ? route(body) : Response.json({ message: "missing" }, { status: 500 });
  }));
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(<SetupClient />));
  await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  return container;
}
async function settle() { await act(async () => { await new Promise((done) => setTimeout(done, 0)); }); }
function type(element: Element | null, value: string) {
  const input = element as HTMLInputElement | HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
const button = (container: Element, text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent?.includes(text))!;
const field = (container: Element, label: string) => [...container.querySelectorAll("label")].find((item) => item.textContent?.startsWith(label))!.querySelector("input, textarea, select")! as HTMLInputElement;
const visibilityCheck = () => window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } }));
const setupGets = () => calls.filter((call) => call.url === "/api/pilot/setup" && !call.body).length;
async function leavePage() {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.innerHTML = "";
}

/** What someone looking at the page can see and use: nothing inside a hidden part. */
const visible = (container: Element) => { const copy = container.cloneNode(true) as Element; copy.querySelectorAll("[hidden]").forEach((part) => part.remove()); return copy; };
const never = () => new Promise<Response>(() => undefined);

describe("a return to the tab", () => {
  const other = { ...owned, accountId: id(91), owned: [{ businessId: id(7), businessName: "Second account's place", venues: [{ ...venue, venueId: id(8), venueName: "Terrace" }] }] };
  const working = () => ({ "GET /api/pilot/setup": () => Response.json(owned), "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }) });
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  async function openTyping() {
    routes = working();
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container); roots.push(root);
    await act(async () => root.render(<SetupClient />));
    await advance(1);
    await act(async () => type(container.querySelector("textarea"), "Half typed"));
    return container;
  }
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it.each([
    ["never answers", never, READ_TIMEOUT_MESSAGE],
    ["fails", () => Response.json({ message: "Setup is busy." }, { status: 503 }), "Setup is busy."],
  ])("hides the page when the account check %s, and gives the same account its typing back", async (_what, answer, words) => {
    const container = await openTyping();
    const typed = container.querySelector("textarea")!;
    routes["GET /api/pilot/setup"] = answer;
    await act(async () => { visibilityCheck(); });
    await advance(READ_LIMIT_MS);
    expect(visible(container).textContent).not.toContain("Synthetic Bistro");
    expect(visible(container).querySelector("[role=alert]")?.textContent).toBe(`${words} Anything you typed is still here.`);
    expect(typed.closest("[hidden][inert]")).not.toBeNull();
    await act(async () => button(container, "Try again").click());
    await advance(READ_LIMIT_MS);
    expect(typed.closest("[hidden][inert]")).not.toBeNull();
    routes = working();
    await act(async () => button(container, "Try again").click());
    await advance(1);
    expect(container.querySelector("textarea")).toBe(typed);
    expect(typed.value).toBe("Half typed");
    expect(typed.closest("[hidden], [inert]")).toBeNull();
    expect(container.contains(document.activeElement)).toBe(true);
    expect(visible(container).querySelector("[role=alert]")).toBeNull();
  });

  it("says nothing about typing on a page without a form", async () => {
    vi.useRealTimers();
    routes = { "GET /api/pilot/setup": () => Response.json({ ...owned, actor: "disabled" }), "GET /api/pilot/workspaces": () => Response.json({ contexts: [] }) };
    const container = await mount();
    expect(visible(container).textContent).toContain("This account is turned off.");
    routes["GET /api/pilot/setup"] = () => Response.json({ message: "Setup is busy." }, { status: 503 });
    await act(async () => { visibilityCheck(); });
    await settle();
    expect(visible(container).querySelector("[role=alert]")?.textContent).toBe("Setup is busy.");
    expect(button(container, "Try again")).toBeTruthy();
    expect(button(container, "Clear what I typed")).toBeUndefined();
  });

  it("hides the page the moment someone comes back, before the check answers, and gives the typing and focus back", async () => {
    const container = await openTyping();
    const typed = container.querySelector("textarea")!;
    typed.focus();
    let answer: (value: Response) => void = () => undefined;
    routes["GET /api/pilot/setup"] = () => new Promise<Response>((done) => { answer = done; });
    let atOnce: Element | null = null;
    await act(async () => { visibilityCheck(); atOnce = typed.closest("[hidden][inert]"); });
    expect(atOnce).not.toBeNull();
    expect(visible(container).textContent).toContain("Checking your account…");
    expect(visible(container).textContent).not.toContain("Synthetic Bistro");
    typed.blur(); // a browser takes the focus off what it hides
    await act(async () => answer(Response.json(owned))); await advance(1);
    expect(visible(container).textContent).toContain("Synthetic Bistro");
    expect(typed.value).toBe("Half typed");
    expect(document.activeElement).toBe(typed);
  });

  it("shows nothing of the earlier account when the account check times out and then names another", async () => {
    const container = await openTyping();
    routes = { "GET /api/pilot/setup": never };
    await act(async () => { visibilityCheck(); });
    await advance(READ_LIMIT_MS);
    expect(visible(container).textContent).not.toContain("Synthetic Bistro");
    routes = { "GET /api/pilot/setup": () => Response.json(other), "GET /api/pilot/workspaces": never };
    await act(async () => button(container, "Try again").click());
    await advance(1);
    expect(container.textContent).toContain("Second account's place");
    expect(container.textContent).not.toContain("Synthetic Bistro");
    expect([...container.querySelectorAll("textarea")].map((item) => item.value).join("")).toBe("");
  });

  it("drops the earlier account's page before the workspaces answer, and when they never do", async () => {
    const container = await openTyping();
    routes = { "GET /api/pilot/setup": () => Response.json(other), "GET /api/pilot/workspaces": never };
    await act(async () => { visibilityCheck(); });
    for (const wait of [1, READ_LIMIT_MS]) {
      await advance(wait);
      expect(container.textContent).not.toContain("Synthetic Bistro");
      expect([...container.querySelectorAll("textarea")].map((item) => item.value).join("")).toBe("");
      expect([...container.querySelectorAll("a")].some((link) => link.getAttribute("href")?.includes(id(1)))).toBe(false);
    }
    expect(container.textContent).toContain("Second account's place");
  });

  it("keeps the forms when only the workspaces fail, and tries those again on their own", async () => {
    const container = await openTyping();
    const typed = container.querySelector("textarea")!;
    routes["GET /api/pilot/workspaces"] = () => Response.json({ message: "Workspaces are busy." }, { status: 503 });
    await act(async () => { visibilityCheck(); });
    await advance(1);
    expect(typed.closest("[hidden]")).toBeNull();
    expect(container.querySelector("[aria-labelledby=setup-next] [role=alert]")?.textContent).toBe("Workspaces are busy.");
    routes = working();
    await act(async () => button(container.querySelector("[aria-labelledby=setup-next]")!, "Try again").click());
    await advance(1);
    expect(container.querySelector("textarea")).toBe(typed);
    expect(typed.value).toBe("Half typed");
    expect(container.textContent).toContain("Add at least one wine to your list first.");
    expect(container.querySelector("[aria-labelledby=setup-next] [role=alert]")).toBeNull();
  });

  it("asks for a sign-in when the workspaces say the session has ended", async () => {
    const container = await openTyping();
    routes["GET /api/pilot/workspaces"] = () => Response.json({ message: "Sign in again to continue." }, { status: 401 });
    await act(async () => { visibilityCheck(); });
    await advance(1);
    expect(container.querySelector("a")?.getAttribute("href")).toBe("/login");
    expect(container.textContent).not.toContain("Synthetic Bistro");
  });
});

describe("restaurant setup", () => {
  it("says a page that never answers is taking too long, and tries again when asked", async () => {
    vi.useFakeTimers();
    try {
      routes = { "GET /api/pilot/setup": () => new Promise<Response>(() => undefined) };
      const container = document.createElement("div"); document.body.append(container);
      const root = createRoot(container); roots.push(root);
      await act(async () => root.render(<SetupClient />));
      await act(async () => { await vi.advanceTimersByTimeAsync(READ_LIMIT_MS); });
      expect(container.querySelector("[role=alert]")?.textContent).toBe(READ_TIMEOUT_MESSAGE);
      routes = { "GET /api/pilot/setup": () => Response.json(owned), "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }) };
      await act(async () => button(container, "Try again")!.click());
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(container.textContent).toContain("Synthetic Bistro");
    } finally { vi.useRealTimers(); }
  });

  it.each([
    ["stay when the workspaces are slow to answer", true, () => new Promise<Response>(() => undefined)],
    ["go when the workspaces are refused", false, () => Response.json({ message: "no" }, { status: 500 })],
  ])("next steps %s on a return to the tab", async (_what, stays, workspaces) => {
    vi.useFakeTimers();
    try {
      const listed = { ...owned, owned: [{ ...owned.owned[0], venues: [{ ...venue, listedWines: 3 }] }] };
      routes = { "GET /api/pilot/setup": () => Response.json(listed), "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }) };
      const container = document.createElement("div"); document.body.append(container);
      const root = createRoot(container); roots.push(root);
      await act(async () => root.render(<SetupClient />));
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      const links = () => [...container.querySelectorAll("a")].map((item) => item.getAttribute("href")).join(" ");
      const before = links();
      expect(before).toContain("/pilot/receiving");
      routes["GET /api/pilot/workspaces"] = workspaces;
      await act(async () => { visibilityCheck(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(READ_LIMIT_MS); });
      expect(links() === before).toBe(stays);
    } finally { vi.useRealTimers(); }
  });

  it("creates a restaurant and keeps the same request key when the same details are sent again", async () => {
    let attempts = 0;
    let status: unknown = empty;
    routes = {
      "GET /api/pilot/setup": () => Response.json(status),
      "POST /api/pilot/setup": () => {
        attempts += 1;
        if (attempts === 1) return Response.json({ code: "SETUP_BUSY", message: "The restaurant was busy for a moment." }, { status: 503 });
        status = owned;
        return Response.json(created);
      },
      "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }),
    };
    const container = await mount();
    const [business, venueName] = container.querySelectorAll("input");
    await act(async () => { type(business, " Synthetic Bistro "); type(venueName, "Dining room"); type(container.querySelector("textarea"), "Cellar\n\n"); });
    await act(async () => { button(container, "Create my restaurant").click(); });
    await settle();
    expect(container.textContent).toContain("The restaurant was busy for a moment.");
    await act(async () => { button(container, "Create my restaurant").click(); });
    await settle();
    const posts = calls.filter((call) => call.url === "/api/pilot/setup" && call.body);
    expect(posts).toHaveLength(2);
    expect(posts[0].body).toEqual(posts[1].body);
    expect(posts[0].body).toMatchObject({ businessName: "Synthetic Bistro", venueName: "Dining room", places: ["Cellar"] });
    expect(container.textContent).toContain("Your wine list");
    expect(sessionStorage.length).toBe(0);
  });

  it("resumes at the wine list from what the server says, and holds receiving until a wine is listed", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json(owned), "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }) };
    const container = await mount();
    expect(container.textContent).toContain("Synthetic Bistro");
    expect(container.textContent).toContain("Add at least one wine to your list first.");
    expect([...container.querySelectorAll("a")].some((link) => link.textContent?.includes("Receive your first delivery"))).toBe(false);
  });

  it("reviews pasted wines, shows refused rows and reports the saved counts", async () => {
    let status: unknown = owned;
    routes = {
      "GET /api/pilot/setup": () => Response.json(status),
      "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }),
      "POST /api/pilot/setup/wines": (body) => {
        const wines = (body as { wines: unknown[] }).wines;
        status = { ...owned, owned: [{ ...owned.owned[0], venues: [{ ...venue, listedWines: wines.length }] }] };
        return Response.json({
          version: 1, kind: "add_wines", businessId: id(1), venueId: id(2),
          wines: wines.map((wine, index) => ({ line: index + 1, ...(wine as object), vintageYear: 2020, packageId: id(10 + index), approvalId: id(20 + index), outcome: index === 0 ? "added" : "already_listed" })),
          added: 1, alreadyListed: 1, listedAgain: 0, replayed: false,
        });
      },
    };
    const container = await mount();
    await act(async () => { type(container.querySelector("textarea[placeholder]"), "Domaine Example,Rouge,2020,750\nExample Estate,Blanc,2020,\n,No producer,2020,750"); });
    await act(async () => { button(container, "Read these rows").click(); });
    expect(container.textContent).toContain("1 row was not added");
    expect(container.textContent).toContain("Row 2: ,No producer,2020,750");
    expect((container.querySelector("textarea[placeholder]") as HTMLTextAreaElement).value).toBe("Producer,Wine,Vintage,Size\n,No producer,2020,750");
    expect(container.textContent).toContain("size not given, 750 ml used");
    expect(calls.some((call) => call.url === "/api/pilot/setup/wines")).toBe(false);
    await act(async () => { button(container, "Save 2 wines to the list").click(); });
    await settle();
    expect(container.textContent).toContain("Saved to the wine list: 1 added, 1 were already on the list.");
    expect([...container.querySelectorAll("a")].find((link) => link.textContent?.includes("Receive your first delivery"))?.getAttribute("href"))
      .toBe(`/pilot/receiving?businessId=${id(1)}&venueId=${id(2)}`);
  });

  it("offers other-access accounts their restaurant first, and turns away a disabled account", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json({ ...empty, otherAccess: true }) };
    let container = await mount();
    expect(container.textContent).toContain("You already work with a restaurant");
    expect(container.textContent).toContain("Create my restaurant");
    document.body.innerHTML = "";
    routes = { "GET /api/pilot/setup": () => Response.json({ ...empty, actor: "disabled" }) };
    container = await mount();
    expect(container.textContent).toContain("This account is turned off.");
    expect(container.querySelector("form")).toBeNull();
  });

  it("clears an unsent draft when the signed-in account changes", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json(empty) };
    const container = await mount();
    await act(async () => { type(container.querySelector("input"), "First account's bistro"); });
    expect(sessionStorage.length).toBe(1);
    await act(async () => { announcePilotSessionChange(); });
    await settle();
    expect(sessionStorage.length).toBe(0);
    expect((container.querySelector("input") as HTMLInputElement).value).toBe("");
  });

  it("never shows one account's unsent restaurant to the next account in the same tab", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json(empty) };
    let container = await mount();
    await act(async () => { type(container.querySelector("input"), "First account's bistro"); });
    await leavePage();
    routes = { "GET /api/pilot/setup": () => Response.json({ ...empty, accountId: id(91) }) };
    container = await mount();
    expect((container.querySelector("input") as HTMLInputElement).value).toBe("");
    expect(sessionStorage.length).toBe(0);
  });

  it("starts the forms over when a return to the tab finds another account", async () => {
    let account = id(90);
    routes = { "GET /api/pilot/setup": () => Response.json({ ...empty, accountId: account }) };
    const container = await mount();
    await act(async () => { type(container.querySelector("input"), "First account's bistro"); });
    account = id(91);
    await act(async () => { visibilityCheck(); });
    await settle();
    expect((container.querySelector("input") as HTMLInputElement).value).toBe("");
  });

  it("ignores a late answer for the previous account, and keeps the next account's typing and request key", async () => {
    let account = id(90);
    let answer!: (response: Response) => void;
    let posts = 0;
    routes = {
      "GET /api/pilot/setup": () => Response.json({ ...empty, accountId: account }),
      "POST /api/pilot/setup": () => {
        posts += 1;
        return posts === 1 ? new Promise<Response>((done) => { answer = done; }) : Response.json({ code: "SETUP_BUSY", message: "The restaurant was busy for a moment." }, { status: 503 });
      },
    };
    const container = await mount();
    await act(async () => { type(field(container, "Restaurant name"), "First bistro"); type(field(container, "First venue"), "Bar"); });
    await act(async () => { button(container, "Create my restaurant").click(); });
    account = id(91);
    await act(async () => { announcePilotSessionChange(); });
    await settle();
    await act(async () => { type(field(container, "Restaurant name"), "Second bistro"); type(field(container, "First venue"), "Room"); });
    await act(async () => { button(container, "Create my restaurant").click(); });
    await settle();
    const stored = () => Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index)).sort();
    const before = stored();
    expect(before).toEqual([`terroir:pilot-setup:${id(91)}:draft:create`, `terroir:pilot-setup:${id(91)}:keys:v1`]);
    const gets = setupGets();
    await act(async () => { answer(Response.json(created)); });
    await settle();
    expect(field(container, "Restaurant name").value).toBe("Second bistro");
    expect(container.textContent).toContain("The restaurant was busy for a moment.");
    expect(stored()).toEqual(before);
    expect(setupGets()).toBe(gets);
  });

  it("ignores a late wine-list answer after the account changed, and keeps the next account's review", async () => {
    let account = id(90);
    let answer!: (response: Response) => void;
    routes = {
      "GET /api/pilot/setup": () => Response.json({ ...owned, accountId: account }),
      "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }),
      "POST /api/pilot/setup/wines": () => new Promise<Response>((done) => { answer = done; }),
    };
    const container = await mount();
    await act(async () => { type(container.querySelector("textarea[placeholder]"), "A,Red,2019,750"); });
    await act(async () => { button(container, "Read these rows").click(); });
    await act(async () => { button(container, "Save 1 wine to the list").click(); });
    account = id(91);
    await act(async () => { announcePilotSessionChange(); });
    await settle();
    await act(async () => { type(container.querySelector("textarea[placeholder]"), "B,White,2020,750"); });
    await act(async () => { button(container, "Read these rows").click(); });
    const draft = `terroir:pilot-setup:${id(91)}:draft:wines:${id(2)}`;
    expect(sessionStorage.getItem(draft)).not.toBeNull();
    const gets = setupGets();
    await act(async () => { answer(Response.json({ version: 1, kind: "add_wines", businessId: id(1), venueId: id(2), wines: [], added: 1, alreadyListed: 0, listedAgain: 0, replayed: false })); });
    await settle();
    expect(container.textContent).toContain("Check before saving · 1 wine");
    expect(container.textContent).not.toContain("Saved to the wine list");
    expect(sessionStorage.getItem(draft)).not.toBeNull();
    expect(setupGets()).toBe(gets);
  });

  it("keeps the typing and says why when the account already has a restaurant", async () => {
    routes = {
      "GET /api/pilot/setup": () => Response.json(empty),
      "POST /api/pilot/setup": () => Response.json({ code: "SETUP_ALREADY_OWNS", message: "This account already has a restaurant." }, { status: 409 }),
    };
    const container = await mount();
    await act(async () => { type(field(container, "Restaurant name"), "North"); type(field(container, "First venue"), "Bar"); });
    const gets = setupGets();
    await act(async () => { button(container, "Create my restaurant").click(); });
    await settle();
    expect(container.textContent).toContain("This account already has a restaurant.");
    expect(field(container, "Restaurant name").value).toBe("North");
    expect(setupGets()).toBe(gets + 1);
  });

  it("shows a rename made elsewhere, and says so when the venue name is cleared", async () => {
    let status: unknown = owned;
    routes = { "GET /api/pilot/setup": () => Response.json(status), "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }) };
    const container = await mount();
    status = { ...owned, owned: [{ ...owned.owned[0], venues: [{ ...venue, venueName: "Main room" }] }] };
    await act(async () => { visibilityCheck(); });
    await settle();
    expect(field(container, "Venue name").value).toBe("Main room");
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    await act(async () => { type(field(container, "Venue name"), " "); });
    await act(async () => { button(container, "Save venue changes").click(); });
    expect(container.textContent).toContain("Give the venue a name.");
    expect(calls.some((call) => call.url === "/api/pilot/setup/venues")).toBe(false);
  });

  it("keeps the rows still to fix when one wine is typed by hand, and keeps that form open", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json(owned), "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }) };
    const container = await mount();
    await act(async () => { type(container.querySelector("textarea[placeholder]"), "A,Red,2019,750\n,No producer,2020,750\nB,,2020,750"); });
    await act(async () => { button(container, "Read these rows").click(); });
    expect(container.textContent).toContain("2 rows were not added");
    await act(async () => { type(field(container, "Producer"), "Typed House"); type(field(container, "Wine"), "Blanc"); });
    await act(async () => { button(container, "Add to the review list").click(); });
    expect(container.textContent).toContain("2 rows were not added");
    expect(container.textContent).toContain("Check before saving · 2 wines");
    expect([...container.querySelectorAll("details")].find((item) => item.querySelector("summary")?.textContent === "Type one wine")!.open).toBe(true);
  });

  it("lets someone leave with a row still to fix, and shows that row when they come back", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json(owned), "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }) };
    const container = await mount();
    await act(async () => type(field(container, "Rows to read"), "Domaine Example,,2020,750 ml"));
    await act(async () => button(container, "Read these rows").click());
    expect(container.textContent).toContain("1 row was not added");
    expect(requestWorkspaceNavigation("/pilot/service")).toBe(true);
    // Signing out clears what this tab keeps, and says itself why it was held.
    expect(requestWorkspaceNavigation("sign-out")).toBe(false);
    await leavePage();
    const back = await mount();
    const rows = field(back, "Rows to read");
    expect(rows.value).toContain("Domaine Example,,2020,750 ml");
    expect(rows.closest("details")!.open).toBe(true);
  });

  it("still holds the page while wines are being saved, and when this browser can't keep the rows", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json(owned), "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }), "POST /api/pilot/setup/wines": never };
    const container = await mount();
    await act(async () => type(field(container, "Rows to read"), "Domaine Example,Village Rouge,2020,750 ml"));
    await act(async () => button(container, "Read these rows").click());
    expect(requestWorkspaceNavigation("/pilot/service")).toBe(true);
    const full = vi.spyOn(sessionStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
    await act(async () => type(field(container, "Rows to read"), "Another"));
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/service")).toBe(false); });
    expect(container.querySelector("[role=alert]")?.textContent).toContain("can't keep these wines");
    full.mockRestore();
    await act(async () => type(field(container, "Rows to read"), ""));
    expect(requestWorkspaceNavigation("/pilot/service")).toBe(true);
    await act(async () => button(container, "Save 1 wine").click());
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/service")).toBe(false); });
    expect(container.querySelector("[role=alert]")?.textContent).toBe("Your wines are still being saved. Wait for the result.");
  });

  it("holds the page while a wine is half typed beside a pasted list, and says so where it was typed", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json(owned), "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }) };
    const container = await mount();
    await act(async () => type(field(container, "Rows to read"), "Domaine Example,,2020,750 ml"));
    await act(async () => type(field(container, "Producer"), "Half Typed Estate"));
    const typing = field(container, "Producer").closest("details")!;
    typing.open = false;
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/service")).toBe(false); });
    expect(typing.querySelector("[role=alert]")?.textContent).toBe("This wine isn't on the review list yet. Add it, or clear its boxes, then leave.");
    expect(typing.open).toBe(true);
    // Clearing the boxes is enough, the bottle size too, and the words go with them.
    await act(async () => type(field(container, "Producer"), ""));
    await act(async () => type(field(container, "Bottle size"), ""));
    expect(typing.querySelector("[role=alert]")).toBeNull();
    expect(requestWorkspaceNavigation("/pilot/service")).toBe(true);
    await act(async () => type(field(container, "Bottle size"), "1.5 L"));
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/service")).toBe(false); });
  });

  it("brings the reason into view each time leaving is held", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json(owned), "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }), "POST /api/pilot/setup/wines": never };
    const seen: string[] = [];
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value(this: HTMLElement) { seen.push(this.textContent ?? ""); } });
    try {
      const container = await mount();
      await act(async () => type(field(container, "Producer"), "Half Typed Estate"));
      for (const times of [1, 2]) {
        await act(async () => { requestWorkspaceNavigation("/pilot/service"); });
        expect(seen).toHaveLength(times);
      }
      expect(seen[1]).toContain("isn't on the review list yet");
      await act(async () => type(field(container, "Wine"), "Rouge"));
      await act(async () => button(container, "Add to the review list").click());
      await act(async () => button(container, "Save 1 wine").click());
      expect(seen).toHaveLength(2);
      await act(async () => { requestWorkspaceNavigation("/pilot/service"); });
      expect(seen[2]).toContain("still being saved");
    } finally { Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView"); }
  });

  it.each(["Set this venue's time zone and currency", "Give your team access"])("asks before the link \"%s\" leaves something unfinished", async (words) => {
    routes = { "GET /api/pilot/setup": () => Response.json(owned), "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }) };
    const container = await mount();
    const link = [...container.querySelectorAll("a")].find((item) => item.textContent === words)!;
    const follow = async (how: MouseEventInit = {}) => {
      const click = new MouseEvent("click", { bubbles: true, cancelable: true, ...how });
      let held = false;
      const stop = (event: Event) => { held = event.defaultPrevented; event.preventDefault(); };
      window.addEventListener("click", stop, { once: true });
      await act(async () => { link.dispatchEvent(click); });
      return held;
    };
    expect(await follow()).toBe(false);
    await act(async () => type(field(container, "Producer"), "Half Typed Estate"));
    expect(await follow()).toBe(true);
    // A click that opens a new tab leaves nothing.
    for (const how of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) expect(await follow(how)).toBe(false);
  });

  it("keeps saying a save may have gone through while rows are pasted and leaving is held", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json(owned), "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }), "POST /api/pilot/setup/wines": () => Promise.reject(new TypeError("offline")) };
    const container = await mount();
    const says = (words: string) => [...container.querySelectorAll("[role=alert]")].filter((item) => item.textContent?.includes(words)).length;
    await act(async () => type(field(container, "Rows to read"), "Domaine Example,Village Rouge,2020,750 ml"));
    await act(async () => button(container, "Read these rows").click());
    await act(async () => button(container, "Save 1 wine").click()); await settle();
    expect(says("don't know if this was saved")).toBe(1);
    const full = vi.spyOn(sessionStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
    await act(async () => type(field(container, "Rows to read"), "Another"));
    expect(says("don't know if this was saved")).toBe(1);
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/service")).toBe(false); });
    expect([says("don't know if this was saved"), says("can't keep these wines")]).toEqual([1, 1]);
    // Editing answers only the reason for holding the page.
    await act(async () => type(field(container, "Rows to read"), "Another one"));
    expect([says("don't know if this was saved"), says("can't keep these wines")]).toEqual([1, 0]);
    full.mockRestore();
    routes["POST /api/pilot/setup/wines"] = never;
    await act(async () => button(container, "Save 1 wine").click());
    expect(says("don't know if this was saved")).toBe(0);
  });

  it("gives one reason and one scroll when a half-typed wine and full storage both hold the page, the wine first", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json(owned), "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }) };
    const seen: string[] = [];
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value(this: HTMLElement) { seen.push(this.textContent ?? ""); } });
    const full = vi.spyOn(sessionStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
    try {
      const container = await mount();
      const leave = () => act(async () => { expect(requestWorkspaceNavigation("/pilot/service")).toBe(false); });
      // Whichever box was typed in last, the order is the same.
      for (const [label, value] of [["Rows to read", "Another"], ["Producer", "Half Typed Estate"], ["Rows to read", "Another one"], ["Wine", "Rouge"]]) {
        await act(async () => type(field(container, label), value));
        if (field(container, "Producer").value === "") continue;
        seen.length = 0; await leave();
        expect(seen).toEqual([expect.stringContaining("isn't on the review list yet")]);
        expect(container.querySelectorAll("[role=alert]")).toHaveLength(1);
      }
      for (const label of ["Producer", "Wine"]) await act(async () => type(field(container, label), ""));
      seen.length = 0; await leave();
      expect(seen).toEqual([expect.stringContaining("can't keep these wines")]);
    } finally { full.mockRestore(); Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView"); }
  });

  it.each([
    ["a half-typed wine", ["Producer"]],
    ["pasted rows", ["Rows to read"]],
    ["a venue's new name and rooms", ["Venue name", "Add rooms"]],
    ["another venue", ["New venue name", "Its rooms"]],
    ["a new restaurant", ["Restaurant name", "First venue"]],
  ])("lets someone clear %s, then leave or sign out, when the account check fails", async (what, labels) => {
    routes = { "GET /api/pilot/setup": () => Response.json(owned), "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }) };
    if (what === "a new restaurant") routes["GET /api/pilot/setup"] = () => Response.json(empty);
    const container = await mount(), working = routes["GET /api/pilot/setup"];
    const before = labels.map((label) => field(container, label).value);
    for (const label of labels) await act(async () => type(field(container, label), "Half typed"));
    routes["GET /api/pilot/setup"] = () => Response.json({ message: "Setup is busy." }, { status: 503 });
    await act(async () => { visibilityCheck(); }); await settle();
    await act(async () => { expect(requestWorkspaceNavigation("sign-out")).toBe(false); });
    await act(async () => button(visible(container), "Clear what I typed") && button(container, "Clear what I typed").click());
    for (const place of ["/pilot/service", "sign-out"]) expect(requestWorkspaceNavigation(place)).toBe(true);
    expect(sessionStorage.length).toBe(0);
    routes["GET /api/pilot/setup"] = working;
    await act(async () => button(container, "Try again").click()); await settle();
    expect(labels.map((label) => field(container, label).value)).toEqual(before);
  });

  it.each([
    ["succeeds", () => Response.json({ version: 1, kind: "add_wines", businessId: id(1), venueId: id(2), wines: [], added: 1, alreadyListed: 0, listedAgain: 0, replayed: false }), "Saved to the wine list: 1 added."],
    ["fails", () => Response.json({ message: "The save got no answer." }, { status: 503 }), "The save got no answer."],
  ])("still holds the page for a save on its way after clearing, and says how it ended when it %s", async (_how, reply, words) => {
    routes = { "GET /api/pilot/setup": () => Response.json(owned), "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }) };
    let answer: (value: Response) => void = () => undefined;
    routes["POST /api/pilot/setup/wines"] = () => new Promise<Response>((done) => { answer = done; });
    const container = await mount(), working = routes["GET /api/pilot/setup"];
    await act(async () => type(field(container, "Rows to read"), "Domaine Example,Village Rouge,2020,750 ml\n,No producer,2020,750 ml"));
    await act(async () => button(container, "Read these rows").click());
    await act(async () => type(field(container, "Producer"), "Half Typed Estate"));
    await act(async () => button(container, "Save 1 wine").click());
    routes["GET /api/pilot/setup"] = () => Response.json({ message: "Setup is busy." }, { status: 503 });
    await act(async () => { visibilityCheck(); }); await settle();
    await act(async () => button(container, "Clear what I typed").click());
    for (const place of ["/pilot/service", "sign-out"]) await act(async () => { expect(requestWorkspaceNavigation(place)).toBe(false); });
    routes["GET /api/pilot/setup"] = working;
    await act(async () => button(container, "Try again").click()); await settle();
    expect(visible(container).textContent).toContain("Your wines are still being saved.");
    await act(async () => answer(reply())); await settle();
    expect(visible(container).textContent).toContain(words);
    expect(visible(container).textContent).not.toContain("still being saved");
    // The answer brings nothing cleared back.
    expect([field(container, "Rows to read").value, field(container, "Producer").value]).toEqual(["", ""]);
    expect(requestWorkspaceNavigation("sign-out")).toBe(true);
  });

  it("clears an unknown save outcome with the wines it was about", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json(owned), "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }) };
    routes["POST /api/pilot/setup/wines"] = () => Promise.reject(new TypeError("offline"));
    const container = await mount();
    await act(async () => type(field(container, "Rows to read"), "Domaine Example,Village Rouge,2020,750 ml"));
    await act(async () => button(container, "Read these rows").click());
    await act(async () => button(container, "Save 1 wine").click()); await settle();
    expect(container.textContent).toContain("don't know if this was saved");
    routes["GET /api/pilot/setup"] = () => Response.json({ message: "Setup is busy." }, { status: 503 });
    await act(async () => { visibilityCheck(); }); await settle();
    await act(async () => button(container, "Clear what I typed").click());
    expect(container.textContent).not.toContain("don't know if this was saved");
    expect(requestWorkspaceNavigation("sign-out")).toBe(true);
  });

  it("lets an owner of two restaurants choose which one to set up, and names it", async () => {
    const second = { businessId: id(4), businessName: "Second Table", venues: [{ ...venue, venueId: id(5), venueName: "Patio" }] };
    routes = { "GET /api/pilot/setup": () => Response.json({ ...owned, owned: [...owned.owned, second] }), "GET /api/pilot/workspaces": () => Response.json({ contexts: [context] }) };
    const container = await mount();
    expect(container.querySelector("#setup-restaurant")?.textContent).toBe("Synthetic Bistro");
    await act(async () => {
      const select = field(container, "Restaurant") as unknown as HTMLSelectElement;
      select.value = id(4);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.querySelector("#setup-restaurant")?.textContent).toBe("Second Table");
    expect(container.textContent).toContain("Add the wines you buy for Patio.");
  });

  it("sends a signed-out visitor to sign in", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json({ message: "Sign in again to continue." }, { status: 401 }) };
    const container = await mount();
    expect(container.querySelector("a")?.getAttribute("href")).toBe("/login");
  });
});

describe("next steps", () => {
  it("lists only what the workspace allows", () => {
    const plan = nextStepsPlan({ ...context, capabilities: { receive: false, correct: false, service: true, count: false, collection: false } } as never, 3);
    expect(plan.steps.map((step) => step.path)).toEqual(["/pilot/service"]);
    expect(nextStepsPlan(context as never, 1).steps[0]).toMatchObject({ path: "/pilot/receiving", action: "Receive your first delivery" });
  });
});

describe("the way home from Setup", () => {
  it("asks before Open my restaurant leaves, and leaves a new-tab click alone", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json({ ...empty, otherAccess: true }) };
    const container = await mount();
    const link = [...container.querySelectorAll("a")].find((item) => item.textContent === "Open my restaurant")!;
    const heard = vi.fn();
    const keep = (event: Event) => { heard((event as CustomEvent).detail); event.preventDefault(); };
    window.addEventListener("terroir:workspace-navigation", keep);
    try {
      const press = (init: MouseEventInit = {}) => { const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init }); link.dispatchEvent(event); return event; };
      expect(press({ ctrlKey: true }).defaultPrevented).toBe(false);
      expect(heard).not.toHaveBeenCalled();
      expect(press().defaultPrevented).toBe(true);
      expect(heard).toHaveBeenCalledExactlyOnceWith({ destination: "/pilot" });
    } finally { window.removeEventListener("terroir:workspace-navigation", keep); }
  });

  it("lets Open my restaurant leave while a typed create form is kept in this tab", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json({ ...empty, otherAccess: true }) };
    const container = await mount();
    await act(async () => type(field(container, "Restaurant name"), "Synthetic Bistro"));
    const link = [...container.querySelectorAll("a")].find((item) => item.textContent === "Open my restaurant")!;
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it("holds Open my restaurant and says why when this browser can't keep the typing", async () => {
    routes = { "GET /api/pilot/setup": () => Response.json({ ...empty, otherAccess: true }) };
    const container = await mount();
    const full = vi.spyOn(sessionStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
    try {
      await act(async () => type(field(container, "Restaurant name"), "Synthetic Bistro"));
      const link = [...container.querySelectorAll("a")].find((item) => item.textContent === "Open my restaurant")!;
      const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
      await act(async () => { link.dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(true);
      expect(container.querySelector("[role=alert]")?.textContent).toContain("can't keep what you typed");
    } finally { full.mockRestore(); }
  });
});
