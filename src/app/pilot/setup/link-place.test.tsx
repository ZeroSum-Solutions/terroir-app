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
const team = (businessId: string) => ({ version: 1, businessId, venues: [], members: [] });

const gets: string[] = [];
const roots: Root[] = [];
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  gets.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    gets.push(input);
    if (input.startsWith("/api/pilot/setup")) return Response.json(status);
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
});
