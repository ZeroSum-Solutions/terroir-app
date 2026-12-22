import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { announcePilotSessionChange } from "@/lib/pilot/navigation-events";
import { nextStepsPlan } from "./next-steps-plan";
import { SetupClient } from "./setup-client";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const venue = { venueId: id(2), venueName: "Dining room", places: ["Cellar"], listedWines: 0 };
const owned = { version: 1, actor: "active", owned: [{ businessId: id(1), businessName: "Synthetic Bistro", venues: [venue] }], otherAccess: false };
const empty = { version: 1, actor: "none", owned: [], otherAccess: false };
const context = { kind: "business", tenantId: id(1), tenantName: "Synthetic Bistro", venueId: id(2), venueName: "Dining room", capabilities: { receive: true, correct: true, service: true, count: true, collection: false } };
const created = { version: 1, kind: "create_restaurant", businessId: id(1), businessName: "Synthetic Bistro", venueId: id(2), venueName: "Dining room", places: [{ placeId: id(3), name: "Cellar" }], replayed: false };

type Call = { url: string; body: unknown };
const calls: Call[] = [];
let routes: Record<string, (body: unknown) => Response> = {};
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

describe("restaurant setup", () => {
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
    expect(container.textContent).toContain("Row 3");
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
