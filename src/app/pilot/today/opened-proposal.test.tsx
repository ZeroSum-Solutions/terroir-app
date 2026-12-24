import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSINESS, VENUE, countProposalRead, countResult, executedResult, proposalView } from "@/domains/agents/proposal-view.test-helper";
import TodayPage from "./page";
import { TodayClient } from "./today-client";

vi.mock("./today-access-api", () => ({ loadVenueCapabilities: async () => null }));
vi.mock("motion/react", () => ({
  motion: { button: ({ children, whileTap: _w, transition: _t, ...dom }: Record<string, unknown>) => createElement("button", dom, children as ReactNode) },
}));

const scope = { businessId: BUSINESS, venueId: VENUE };
const id = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OLD = id(1);
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const newest = Array.from({ length: 100 }, (_, n) => proposalView({ id: id(1000 + n), status: "executed", result: executedResult() }));

let root: Root;
let container: HTMLDivElement;
let receipts: unknown[];
let listStatus: number;
let countStatus: number;
/** What reading the old one on its own answers. */
let single: () => Response | Promise<Response>;
let onPost: () => unknown;
let singleReads: string[];

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({
    matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
  });
  receipts = newest; listStatus = 200; countStatus = 200; singleReads = [];
  single = () => json(200, { scope, proposal: proposalView({ id: OLD }) });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith("/api/pilot/brief")) return json(503, {});
    if (init?.method === "POST") return json(200, { proposal: onPost() });
    if (url.includes("proposalId=")) { singleReads.push(url); return single(); }
    if (url.includes("kind=count.commit")) return json(countStatus, { scope, proposals: [], skipped: 0 });
    return json(listStatus, { scope, proposals: receipts });
  }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
async function render(openedId: string | null = OLD) { await act(async () => root.render(<TodayClient initialScope={scope} openedId={openedId ?? undefined} />)); await settle(); }
const button = (text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === text);
async function press(text: string) { await act(async () => button(text)!.click()); await settle(); }
const opened = () => container.querySelector("section[aria-labelledby='today-opened-heading']");
async function refresh() {
  await act(async () => { window.dispatchEvent(new CustomEvent("terroir:proposal-changed", { detail: scope })); });
  await settle();
}

describe("one receipt or count opened by its link", () => {
  it("shows one older than the newest 100, ready to decide, and keeps it after the decision", async () => {
    await render();
    expect(singleReads).toHaveLength(1);
    expect(opened()?.querySelector(`[data-proposal-id="${OLD}"]`)).not.toBeNull();
    expect(container.querySelectorAll(`[data-proposal-id="${OLD}"]`)).toHaveLength(1);
    onPost = () => {
      const done = proposalView({ id: OLD, status: "executed", result: executedResult() });
      single = () => json(200, { scope, proposal: done });
      return done;
    };
    await press("Confirm receipt");
    expect(opened()?.textContent).toContain("Received");
    expect(button("Confirm receipt")).toBeUndefined();
  });

  it("shows an old count with its amounts, and undoes it from there", async () => {
    const executed = { id: OLD, status: "executed", undoEligible: true, canUndo: true, result: countResult() };
    single = () => json(200, { scope, proposal: countProposalRead(executed) });
    await render();
    expect(opened()?.textContent).toContain("Undoing changes stock like this");
    expect(button("Undo count")!.disabled).toBe(false);
  });

  it("leads with it and never reads it twice when the list already holds it", async () => {
    receipts = [proposalView({ id: id(2) }), proposalView({ id: OLD })];
    await render(OLD.toUpperCase());
    expect(singleReads).toHaveLength(0);
    expect(opened()?.querySelectorAll("[data-proposal-id]")).toHaveLength(1);
    expect(container.querySelectorAll("[data-proposal-id]")).toHaveLength(2);
  });

  it("says so when it isn't there to see, and offers another try only when it couldn't load", async () => {
    single = () => json(403, { code: "STOCK_PERMISSION_DENIED", message: "No." });
    await render();
    expect(container.textContent).toContain("The one you opened isn’t at this venue, or this account can’t see it.");
    expect(button("Open it again")).toBeUndefined();
    single = () => json(503, {});
    await refresh();
    expect(container.textContent).toContain("The one you opened can’t load right now.");
    single = () => json(200, { scope, proposal: proposalView({ id: OLD }) });
    await press("Open it again");
    expect(opened()).not.toBeNull();
    expect(container.textContent).not.toContain("can’t load right now");
  });

  it("says it is opening while the read is on its way", async () => {
    receipts = [];
    await render(null);
    single = () => new Promise(() => undefined);
    await render();
    expect(container.textContent).toContain("Opening the one you chose…");
  });

  it("keeps the card, and says it is behind, when only its own refresh fails", async () => {
    await render();
    single = () => json(503, {});
    await refresh();
    expect(opened()?.querySelector(`[data-proposal-id="${OLD}"]`)).not.toBeNull();
    expect(container.textContent).toContain("The one you opened couldn’t refresh, so this is how it was before.");
    const alert = [...container.querySelectorAll("[role='alert']")].find((item) => item.textContent?.includes("couldn’t refresh"));
    expect(alert?.className).toContain("bg-risk-wash");
  });

  it("shows an opened count as it is now even while the count list is down", async () => {
    single = () => json(200, { scope, proposal: countProposalRead({ id: OLD }) });
    await render();
    countStatus = 503;
    const undone = { id: OLD, status: "executed", undoState: "undone", result: countResult(), undoResult: countResult() };
    single = () => json(200, { scope, proposal: countProposalRead(undone) });
    await refresh();
    expect(opened()?.textContent).toContain("Undone");
    expect(container.querySelectorAll("[data-count-proposal-id]")).toHaveLength(1);
  });

  it("asks for a sign-in when that is why it can't be read", async () => {
    single = () => json(401, {});
    await render();
    expect(container.textContent).toContain("Sign in to see what needs a decision.");
  });

  it("drops a count this account may no longer see, even while the count list is down", async () => {
    single = () => json(200, { scope, proposal: countProposalRead({ id: OLD }) });
    await render();
    countStatus = 503;
    single = () => json(403, {});
    await refresh();
    expect(opened()).toBeNull();
    expect(container.textContent).toContain("The one you opened isn’t at this venue, or this account can’t see it.");
  });

  it("keeps a half-typed reason when opening it moves its card", async () => {
    receipts = [proposalView({ id: OLD })];
    await render(null);
    await act(async () => {
      const input = container.querySelector<HTMLInputElement>("article input")!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Short two bottles");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await render();
    expect(opened()?.querySelector("input")?.value).toBe("Short two bottles");
  });

  it("passes on only a well-formed id from the address", async () => {
    const page = async (proposalId: string | string[]) => JSON.stringify(await TodayPage({ searchParams: Promise.resolve({ ...scope, proposalId }) }));
    expect(await page(OLD)).toContain(`"openedId":"${OLD}"`);
    expect(await page("not-an-id")).not.toContain("openedId\":\"");
    expect(await page([OLD, OLD])).not.toContain("openedId\":\"");
  });
});
