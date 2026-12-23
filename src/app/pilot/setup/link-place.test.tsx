import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SetupClient } from "./setup-client";
import { TeamClient } from "../team/team-client";

const nav = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(nav.query) }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const place = (business: number, name: string, venues: [number, string][]) => ({ businessId: id(business), businessName: name, venues: venues.map(([venue, venueName]) => ({ venueId: id(venue), venueName, places: ["Cellar"], listedWines: 0 })) });
const status = { version: 1, actor: "active", owned: [place(1, "First Bistro", [[2, "Dining room"], [3, "Bar"]]), place(11, "Second Bistro", [[12, "Terrace"]])], otherAccess: false, accountId: id(90) };
const team = (businessId: string) => ({ version: 1, businessId, venues: status.owned.find((item) => item.businessId === businessId)!.venues.map(({ venueId, venueName }) => ({ venueId, venueName })), members: [] });
let current: unknown = status;
let created = false;

const gets: string[] = [];
const roots: Root[] = [];
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  gets.length = 0;
  current = status;
  created = false;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    gets.push(input);
    if (input.startsWith("/api/pilot/setup")) {
      if (init?.method === "POST") {
        created = true;
        current = { ...status, owned: [place(21, "New Bistro", [[22, "Hall"]])] };
        return Response.json({ version: 1, kind: "create_restaurant", businessId: id(21), businessName: "New Bistro", venueId: id(22), venueName: "Hall", places: [], replayed: false });
      }
      return Response.json(current);
    }
    if (input.startsWith("/api/pilot/workspaces")) return Response.json({ contexts: [] });
    if (input.startsWith("/api/pilot/team")) return Response.json(team(new URL(input, "http://x").searchParams.get("businessId")!));
    return Response.json({ message: "missing" }, { status: 500 });
  }));
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});
async function mount(element: ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(element));
  await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  return container;
}
const choose = async (select: HTMLSelectElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
};
const select = (container: Element, label: string) => [...container.querySelectorAll("label")].find((item) => item.textContent?.startsWith(label))?.querySelector("select") as HTMLSelectElement | undefined;

describe("Set up from a link", () => {
  it("opens the restaurant and venue the link names when the person owns them", async () => {
    nav.query = `businessId=${id(1)}&venueId=${id(3)}`;
    const container = await mount(<SetupClient />);
    expect(container.querySelector("h2")?.textContent).toBe("First Bistro");
    expect(select(container, "Venue")?.value).toBe(id(3));
    nav.query = `businessId=${id(11)}&venueId=${id(12)}`;
    const second = await mount(<SetupClient />);
    expect(second.querySelector("h2")?.textContent).toBe("Second Bistro");
  });
  it.each([["setup", SetupClient], ["team", TeamClient]])("follows the link to another restaurant on the same page: %s", async (_name, Client) => {
    nav.query = `businessId=${id(11)}&venueId=${id(12)}`;
    const container = await mount(<Client />);
    expect(container.querySelector("h2")?.textContent).toContain("Second Bistro");
    nav.query = `businessId=${id(1)}&venueId=${id(3)}`;
    await act(async () => roots.at(-1)!.render(<Client />));
    await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
    expect(container.querySelector("h2")?.textContent).toContain("First Bistro");
    expect(container.querySelector("h2")?.textContent).not.toContain("Second Bistro");
  });
  it("opens nothing for a restaurant the person does not own, and asks them to choose", async () => {
    nav.query = `businessId=${id(77)}&venueId=${id(78)}`;
    const container = await mount(<SetupClient />);
    expect(container.textContent).not.toContain("Step 1 of 3");
    expect(container.textContent).toContain("Choose a restaurant");
    await choose(select(container, "Restaurant")!, id(11));
    expect(container.querySelector("h2")?.textContent).toBe("Second Bistro");
  });
  it("opens no venue for one the restaurant does not have, and asks them to choose", async () => {
    nav.query = `businessId=${id(11)}&venueId=${id(2)}`;
    const container = await mount(<SetupClient />);
    expect(container.textContent).not.toContain("Step 1 of 3");
    expect(container.textContent).toContain("Choose a venue");
    await choose(select(container, "Venue")!, id(12));
    expect(container.querySelector("h2")?.textContent).toBe("Second Bistro");
  });
});

describe("Team from a link", () => {
  it("reads the team of the restaurant the link names when the person owns it", async () => {
    nav.query = `businessId=${id(11)}`;
    await mount(<TeamClient />);
    expect(gets.filter((url) => url.startsWith("/api/pilot/team"))).toEqual([`/api/pilot/team?businessId=${id(11)}`]);
  });
  it("reads no team for a restaurant the person does not own, and asks them to choose", async () => {
    nav.query = `businessId=${id(77)}`;
    const container = await mount(<TeamClient />);
    expect(gets.filter((url) => url.startsWith("/api/pilot/team"))).toEqual([]);
    expect(container.textContent).toContain("Choose a restaurant");
    await choose(select(container, "Restaurant")!, id(11));
    expect(gets.filter((url) => url.startsWith("/api/pilot/team"))).toEqual([`/api/pilot/team?businessId=${id(11)}`]);
  });
  it("shows no names from a previous account while the next read is pending", async () => {
    nav.query = `businessId=${id(77)}`;
    const container = await mount(<TeamClient />);
    expect(container.textContent).toContain("Second Bistro");
    vi.mocked(fetch).mockImplementationOnce(async () => new Promise<Response>(() => {}));
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "signed-in" } })); });
    expect(container.textContent).not.toContain("Second Bistro");
    expect(container.textContent).toContain("Loading your team");
  });
  it("hides the restaurants when someone comes back to the tab, until the check says whose they are", async () => {
    nav.query = `businessId=${id(77)}`;
    const container = await mount(<TeamClient />);
    let answer!: (response: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(async () => new Promise<Response>((done) => { answer = done; }));
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
    expect(container.textContent).not.toContain("Second Bistro");
    await act(async () => { answer(Response.json(status)); });
    await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
    expect(container.textContent).toContain("Second Bistro");
  });
  it("starts the access form at the venue the link names", async () => {
    nav.query = `businessId=${id(1)}&venueId=${id(3)}`;
    const container = await mount(<TeamClient />);
    expect(select(container, "Venue")?.value).toBe(id(3));
  });
  it("asks for a venue when the link names one the restaurant does not have", async () => {
    nav.query = `businessId=${id(1)}&venueId=${id(12)}`;
    const container = await mount(<TeamClient />);
    expect(select(container, "Venue")?.value).toBe("");
  });
});

describe("Set up after a link to a restaurant the person does not own", () => {
  it("continues with the restaurant just created", async () => {
    current = { ...status, owned: [] };
    nav.query = `businessId=${id(77)}&venueId=${id(78)}`;
    const container = await mount(<SetupClient />);
    const type = async (input: Element, value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const [name, venue] = [...container.querySelectorAll("input")];
    await type(name!, "New Bistro");
    await type(venue!, "Hall");
    await act(async () => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
    expect(created).toBe(true);
    expect(container.textContent).not.toContain("Choose a restaurant");
    expect(container.querySelector("h2")?.textContent).toBe("New Bistro");
  });
  it("sends the team link on from Set up with the restaurant and venue shown", async () => {
    nav.query = `businessId=${id(1)}&venueId=${id(3)}`;
    const container = await mount(<SetupClient />);
    const href = [...container.querySelectorAll("a")].find((item) => item.textContent === "Give your team access")?.getAttribute("href");
    expect(href).toBe(`/pilot/team?businessId=${id(1)}&venueId=${id(3)}`);
  });
});
