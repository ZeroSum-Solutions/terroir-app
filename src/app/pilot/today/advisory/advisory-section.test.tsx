import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSINESS, VENUE, proposalView } from "@/domains/agents/proposal-view.test-helper";
import type { BriefCard, BriefSourceState } from "@/domains/agents/brief/contract";
import { TodayClient } from "../today-client";
import { BRIEF_READ_MS } from "./use-brief";

vi.mock("../today-access-api", () => ({ loadVenueCapabilities: async () => null }));
vi.mock("motion/react", () => ({
  motion: { button: ({ children, whileTap: _w, transition: _t, ...dom }: Record<string, unknown>) => createElement("button", dom, children as ReactNode) },
}));

const scope = { businessId: BUSINESS, venueId: VENUE };
const id = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const card: BriefCard = {
  key: `open_too_long:${VENUE}:one`, kind: "open_too_long", title: "1 bottle open for more than 3 days", detail: "Check before pouring.",
  evidence: [{ subjectId: id(1), label: "Sample Estate · Hill Red", detail: "Bar fridge · open 5 days · 300 ml left", at: { label: "Opened", time: "2026-12-10T20:00:00Z" } }],
  observedAt: "2026-12-15T20:00:00Z", action: { label: "Open Service", path: "/pilot/service" },
};
const brief = (cards: BriefCard[], sources: Partial<Record<BriefCard["kind"], BriefSourceState>> = {}, venueId: string = VENUE) => json(200, {
  actorUserId: id(8), scope: { actorId: id(9), tenantId: BUSINESS, venueId },
  brief: { asOf: "2026-12-15T20:00:00Z", sources: { variance: "ready", open_too_long: "ready", count_overdue: "ready", ...sources }, cards },
});

let root: Root;
let container: HTMLDivElement;
let answer: () => Promise<Response>;
let proposals: unknown[];

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({
    matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
  });
  proposals = [];
  vi.stubGlobal("fetch", vi.fn((url: string) => {
    if (url.startsWith("/api/pilot/brief")) return answer();
    return Promise.resolve(json(200, url.includes("kind=count.commit") ? { scope, proposals: [], skipped: 0 } : { scope, proposals }));
  }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
async function render() {
  await act(async () => root.render(<TodayClient initialScope={scope} />));
  await settle();
}
const EMPTY = "Nothing has been sent here for a decision";
const checkAgain = () => [...container.querySelectorAll("button")].find((button) => button.textContent === "Check again");

describe("advice on Today", () => {
  it("sits below the decisions, links to the right screen, offers no confirm and is not counted as a decision", async () => {
    proposals = [proposalView({ id: id(40), status: "pending" })];
    answer = async () => brief([card]);
    await render();
    expect([...container.querySelectorAll("h2")].map((heading) => heading.textContent)).toEqual(["Needs a decision", "Worth a look"]);
    expect(container.querySelector("[role='status']")?.textContent).toBe("1 item needs a decision.");
    const article = container.querySelector("[data-advisory-key]")!;
    expect(article.querySelector("button")).toBeNull();
    expect(article.querySelector("a")?.getAttribute("href")).toBe(`/pilot/service?businessId=${BUSINESS}&venueId=${VENUE}`);
    expect(article.querySelector("time")?.textContent).toMatch(/^Opened .*Dec/);
    expect(article.textContent).toMatch(/Measured .*Dec/);
  });

  it("shows the empty screen only when there is no advice either", async () => {
    answer = async () => brief([card]);
    await render();
    expect(container.querySelector("[role='status']")?.textContent).toBe("Nothing needs a decision.");
    expect(container.textContent).not.toContain(EMPTY);
    answer = async () => brief([]);
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:proposal-changed", { detail: scope })); });
    await settle();
    expect(container.textContent).toContain(EMPTY);
    expect(container.textContent).not.toContain("Worth a look");
  });

  it("names the one source that failed beside the cards that loaded", async () => {
    answer = async () => brief([card], { variance: "unavailable", count_overdue: "not_permitted" });
    await render();
    expect(container.querySelectorAll("[data-advisory-key]")).toHaveLength(1);
    expect(container.textContent).toContain("Count differences can't be checked right now.");
    expect(container.textContent).not.toContain("last count");
  });

  it.each([
    ["the server answers 503", () => Promise.resolve(json(503, { message: "down" }))],
    ["the request fails", () => Promise.reject(new Error("offline"))],
    ["the answer is for another venue", () => Promise.resolve(brief([card], {}, id(77)))],
  ])("keeps decisions on screen and says so when %s, then recovers", async (_name, failure) => {
    proposals = [proposalView({ id: id(40), status: "pending" })];
    answer = failure;
    await render();
    expect(container.querySelector("article[data-proposal-id]")).not.toBeNull();
    expect(container.querySelector("[data-advisory-key]")).toBeNull();
    expect(container.textContent).toContain("Suggestions can't load right now.");
    answer = async () => brief([card]);
    await act(async () => checkAgain()!.click());
    await settle();
    expect(container.querySelector("[data-advisory-key]")).not.toBeNull();
    expect(checkAgain()).toBeUndefined();
  });

  it("shows decisions while advice is still loading, and clears advice when the session changes", async () => {
    proposals = [proposalView({ id: id(40), status: "pending" })];
    answer = async () => brief([card]);
    await render();
    expect(container.querySelector("[data-advisory-key]")).not.toBeNull();
    answer = () => new Promise(() => undefined);
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await settle();
    expect(container.querySelector("article[data-proposal-id]")).not.toBeNull();
    expect(container.querySelector("[data-advisory-key]")).toBeNull();
  });

  it("stops waiting for a stalled read", async () => {
    vi.useFakeTimers();
    answer = () => new Promise(() => undefined);
    await act(async () => root.render(<TodayClient initialScope={scope} />));
    await act(async () => { await vi.advanceTimersByTimeAsync(BRIEF_READ_MS - 1); });
    expect(container.textContent).not.toContain("Suggestions can't load");
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(container.textContent).toContain("Suggestions can't load right now.");
    expect(container.textContent).toContain(EMPTY);
  });
});
