import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/domains/personas/workspace-context";
import { announcePilotSessionChange } from "@/lib/pilot/navigation-events";
import { cleanup, mount } from "@/test/render";
import { GetStartedClient } from "./get-started-client";

const route = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(route.query) }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const venue: WorkspaceContext = { kind: "business", tenantId: id(21), tenantName: "Sample Group", venueId: id(22), venueName: "Sample Venue", capabilities: { receive: true, correct: false, service: true, count: true, collection: false } };
const own: WorkspaceContext = { kind: "personal", tenantId: id(23), tenantName: "Sample Collector", venueId: null, capabilities: { receive: false, correct: false, service: false, count: false, collection: true } };

beforeEach(() => { route.query = ""; });
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); });

describe("GetStartedClient", () => {
  it("shows one heading while loading and then the guide for the only workspace", async () => {
    let resolve!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(new Promise<Response>((done) => { resolve = done; })));
    const container = await mount(<GetStartedClient />);
    expect(container.querySelector("[role=status]")?.textContent).toContain("Loading");
    expect(container.querySelectorAll("h1")).toHaveLength(1);
    await act(async () => resolve(Response.json({ contexts: [venue] })));
    expect(container.querySelector("h1")?.textContent).toBe("Get ready for service");
    expect(container.querySelectorAll("h1")).toHaveLength(1);
    expect(container.querySelector(`a[href="/pilot/receiving?businessId=${venue.tenantId}&venueId=${venue.venueId}"]`)).not.toBeNull();
  });

  it("asks for sign-in on 401", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
    const container = await mount(<GetStartedClient />);
    expect(container.textContent).toContain("signing in");
    expect(container.querySelector("a")?.getAttribute("href")).toBe("/pilot");
  });

  it("reports an invalid response and retries on request", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ contexts: "broken" })).mockResolvedValueOnce(Response.json({ contexts: [own] }));
    vi.stubGlobal("fetch", fetchMock);
    const container = await mount(<GetStartedClient />);
    expect(container.querySelector("[role=alert]")).not.toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>("[role=alert] button")!.click());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(container.querySelector("h1")?.textContent).toBe("Your collection guide");
  });

  it("offers a choice of workspace when the query names none of several", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ contexts: [venue, own] })));
    const container = await mount(<GetStartedClient />);
    const links = [...container.querySelectorAll("a")].map((link) => link.getAttribute("href"));
    expect(links).toEqual([`/pilot/get-started?businessId=${venue.tenantId}&venueId=${venue.venueId}`, `/pilot/get-started?tenantId=${own.tenantId}`]);
  });

  it("follows the workspace named in the query", async () => {
    route.query = `tenantId=${own.tenantId}`;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ contexts: [venue, own] })));
    const container = await mount(<GetStartedClient />);
    expect(container.querySelector("h1")?.textContent).toBe("Your collection guide");
    expect(container.textContent).not.toContain("Sample Venue");
  });

  it("says when no workspace is assigned", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ contexts: [] })));
    const container = await mount(<GetStartedClient />);
    expect(container.textContent).toContain("No workspace is assigned");
  });

  it("drops the guide on a session change until the next response", async () => {
    let resolve!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ contexts: [venue] })).mockReturnValueOnce(new Promise<Response>((done) => { resolve = done; })));
    const container = await mount(<GetStartedClient />);
    expect(container.querySelector("ol")).not.toBeNull();
    await act(async () => announcePilotSessionChange());
    expect(container.querySelector("ol")).toBeNull();
    expect(container.textContent).toContain("Loading");
    await act(async () => resolve(new Response(null, { status: 401 })));
    expect(container.textContent).toContain("signing in");
  });
});
