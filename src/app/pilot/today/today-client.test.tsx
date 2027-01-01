import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BUSINESS,
  VENUE,
  countProposalRead,
  countProposalSummary,
  countResult,
  executedResult,
  proposalView,
} from "@/domains/agents/proposal-view.test-helper";
import { ACCESS_READ_MS } from "./today-access";
import { TodayClient } from "./today-client";

// Capabilities default to unknown, which leaves every decision to the server.
const access = vi.hoisted(() => ({ next: null as null | { receive: boolean; correct: boolean; service: boolean; count: boolean; collection: boolean } }));
const accessGate = vi.hoisted(() => ({ hold: null as null | Promise<void> }));
vi.mock("./today-access-api", () => ({ loadVenueCapabilities: async () => { if (accessGate.hold) await accessGate.hold; return access.next; } }));

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotion(props: Record<string, unknown>) {
    const { children, whileTap: _w, transition: _t, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button") } };
});

const scope = { businessId: BUSINESS, venueId: VENUE };
const id = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({
    matches: false, media: "", onchange: null, addEventListener: vi.fn(),
    removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  access.next = null;
  accessGate.hold = null;
});

async function renderToday() {
  await act(async () => {
    root.render(<TodayClient initialScope={scope} />);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

function cardOrder(): string[] {
  return [...container.querySelectorAll("article")].map(
    (el) => el.getAttribute("data-proposal-id") ?? el.getAttribute("data-count-proposal-id") ?? "",
  );
}

const findButton = (text: string, rootEl: ParentNode = container) =>
  [...rootEl.querySelectorAll("button")].find((btn) => btn.textContent?.trim() === text);

async function typeSearch(value: string) {
  const input = container.querySelector<HTMLInputElement>("input[type='search']")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("TodayClient unified inbox", () => {
  it("stably orders receiving and count proposals pending-first, newest-first, with deterministic ID tiebreaker", async () => {
    const recPendingOlder = proposalView({ id: id(2), status: "pending", createdAt: "2026-12-01T10:00:00Z" });
    const recPendingTieA = proposalView({ id: id(1), status: "pending", createdAt: "2026-12-01T10:00:00Z" });
    const countPendingNewer = countProposalSummary({ id: id(3), status: "pending", createdAt: "2026-12-01T11:00:00Z" });
    const recExecutedNewest = proposalView({ id: id(4), status: "executed", result: executedResult(), createdAt: "2026-12-01T12:00:00Z" });
    const countUndone = countProposalSummary({
      id: id(5), status: "executed", undoState: "undone", result: countResult(), undoResult: countResult(), createdAt: "2026-12-01T11:30:00Z",
    });

    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => {
      if (url.includes("kind=count.commit")) {
        return Promise.resolve(json(200, { scope, proposals: [countUndone, countPendingNewer], skipped: 0 }));
      }
      return Promise.resolve(json(200, { scope, proposals: [recExecutedNewest, recPendingOlder, recPendingTieA] }));
    }));

    await renderToday();
    expect(container.querySelector("[role='status']")?.textContent).toBe("3 items need a decision.");
    expect(cardOrder()).toEqual([id(3), id(1), id(2), id(4), id(5)]);
    // No duplicate local assistant sheet is mounted inside TodayClient.
    expect(container.querySelector("[aria-label='Ask Terroir']")).toBeNull();
  });

  it("says a failed or stale list in the problem colours, not on a plain card", async () => {
    let down = true;
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (url: string) => down ? json(503, {}) : json(200, { scope, proposals: url.includes("kind=count.commit") ? [] : [proposalView()], skipped: 0 })));
    const alert = () => container.querySelector("[role='alert']");
    await renderToday();
    expect(alert()?.textContent).toContain("Today can't load right now."); expect(alert()?.className).toContain("bg-risk-wash");
    down = false; await act(async () => findButton("Try again")!.click()); await act(async () => { await Promise.resolve(); });
    expect(alert()).toBeNull();
    down = true; await act(async () => { window.dispatchEvent(new CustomEvent("terroir:proposal-changed")); }); await act(async () => { await Promise.resolve(); });
    expect(alert()?.textContent).toContain("Today couldn't refresh."); expect(alert()?.className).toContain("bg-risk-wash");
    expect(container.querySelector("[data-dot]")).toBeNull();
  });

  it("filters by kind, status (including undone vs confirmed), and search query across wine, summary, and ID", async () => {
    const baroloPending = proposalView({
      id: id(10), status: "pending", createdAt: "2026-12-01T10:00:00Z",
      summary: { ...proposalView().summary, wineName: "Reserve Barolo", sourceRef: "DEL-BAROLO" },
    });
    const chablisConfirmed = proposalView({
      id: id(11), status: "executed", result: executedResult(), createdAt: "2026-12-01T09:00:00Z",
      summary: { ...proposalView().summary, wineName: "Grand Cru Chablis", sourceRef: "DEL-CHABLIS" },
    });
    const rejectedRec = proposalView({ id: id(12), status: "rejected", createdAt: "2026-12-01T08:00:00Z" });
    const undoneCount = countProposalSummary({
      id: id(13), status: "executed", undoState: "undone", result: countResult(), undoResult: countResult(), createdAt: "2026-12-01T07:00:00Z",
    });

    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => {
      if (url.includes("kind=count.commit")) return Promise.resolve(json(200, { scope, proposals: [undoneCount], skipped: 0 }));
      return Promise.resolve(json(200, { scope, proposals: [baroloPending, chablisConfirmed, rejectedRec] }));
    }));

    await renderToday();

    const kindGroup = container.querySelector("[aria-label='Filter by proposal kind']")!;
    const statusGroup = container.querySelector("[aria-label='Filter by proposal status']")!;

    await act(async () => findButton("Counts (1)", kindGroup)!.click());
    expect(cardOrder()).toEqual([id(13)]);

    await act(async () => findButton("Receiving (3)", kindGroup)!.click());
    expect(cardOrder()).toEqual([id(10), id(11), id(12)]);

    await act(async () => findButton("All (4)", kindGroup)!.click());
    await act(async () => findButton("Confirmed (1)", statusGroup)!.click());
    expect(cardOrder()).toEqual([id(11)]);

    await act(async () => findButton("Undone (1)", statusGroup)!.click());
    expect(cardOrder()).toEqual([id(13)]);

    await act(async () => findButton("Rejected (1)", statusGroup)!.click());
    expect(cardOrder()).toEqual([id(12)]);

    await act(async () => findButton("All (4)", statusGroup)!.click());
    await typeSearch("Barolo");
    expect(cardOrder()).toEqual([id(10)]);

    await typeSearch(id(13));
    expect(cardOrder()).toEqual([id(13)]);

    await typeSearch("sealed stock");
    expect(cardOrder()).toEqual([id(13)]);
  });

  it("dispatches terroir:open-assistant, refreshes on matching terroir:proposal-changed, and resets on terroir:session-changed", async () => {
    let fetchCalls = 0;
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => {
      fetchCalls += 1;
      if (url.includes("kind=count.commit")) return Promise.resolve(json(200, { scope, proposals: [], skipped: 0 }));
      return Promise.resolve(json(200, { scope, proposals: [proposalView({ id: id(20) })] }));
    }));

    await renderToday();
    // Receipts, counts and advice: one read each.
    expect(fetchCalls).toBe(3);

    // Ask Terroir is in the header, so the page has no second one.
    expect(findButton("Ask Terroir")).toBeFalsy();

    await act(async () => {
      window.dispatchEvent(new CustomEvent("terroir:proposal-changed", { detail: { businessId: id(999), venueId: id(998) } }));
    });
    expect(fetchCalls).toBe(3);

    await act(async () => {
      window.dispatchEvent(new CustomEvent("terroir:proposal-changed", { detail: scope }));
      await Promise.resolve();
    });
    expect(fetchCalls).toBe(6);

    await act(async () => {
      window.dispatchEvent(new Event("terroir:session-changed"));
      await Promise.resolve();
    });
    expect(fetchCalls).toBe(9);
  });

  it("preserves partial-load count error banner and CountProposalCard mandatory quantity inspection", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => {
      if (url.includes("kind=count.commit")) return Promise.resolve(json(503, { message: "down" }));
      return Promise.resolve(json(200, { scope, proposals: [] }));
    }));

    await renderToday();
    expect(container.querySelector("[role='status']")?.textContent).not.toContain("Nothing needs a decision.");
    expect(container.querySelector("[role='alert']")?.textContent).toContain("Count reviews can't load right now.");

    const summary = countProposalSummary({ id: id(30), status: "pending" });
    const detail = countProposalRead({ id: id(30), status: "pending" });
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => {
      if (url.includes(`proposalId=${id(30)}`)) return Promise.resolve(json(200, { scope, proposal: detail }));
      if (url.includes("kind=count.commit")) return Promise.resolve(json(200, { scope, proposals: [summary], skipped: 0 }));
      return Promise.resolve(json(200, { scope, proposals: [] }));
    }));

    await act(async () => findButton("Retry")!.click());
    await act(async () => { await Promise.resolve(); });

    expect(findButton("Confirm count")!.disabled).toBe(true);
    expect(container.textContent).toContain("Look at the amounts before you confirm.");

    await act(async () => findButton("Check the amounts")!.click());
    await act(async () => { await Promise.resolve(); });
    expect(findButton("Confirm count")!.disabled).toBe(false);
    expect(container.textContent).toContain("Records say 500 ml, counted 400 ml (100 ml less)");
  });

  it("points a first day at receiving only for someone who can receive, and never claims nothing was received", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => (url.includes("kind=count.commit")
      ? Promise.resolve(json(200, { scope, proposals: [], skipped: 0 }))
      : Promise.resolve(json(200, { scope, proposals: [] })))));
    access.next = { receive: true, correct: false, service: true, count: false, collection: false };
    await renderToday();
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector("[role='status']")?.textContent).toBe("Nothing needs a decision.");
    expect([...container.querySelectorAll("a")].find((link) => link.textContent === "See what is running low")?.getAttribute("href"))
      .toBe(`/pilot/purchasing?businessId=${scope.businessId}&venueId=${scope.venueId}`);
    expect(container.textContent).toContain("Deliveries saved on Receive go straight into stock");
    expect(container.textContent).not.toMatch(/nothing (was|has been) received/i);
    const receive = container.querySelector<HTMLAnchorElement>("a[href^='/pilot/receiving']");
    expect(receive?.textContent).toBe("Receive a delivery");
    expect(receive?.getAttribute("href")).toContain(`venueId=${VENUE}`);
    expect(container.querySelector("a[href^='/pilot/count']")).toBeNull();
    expect(container.querySelector("[aria-label='Filter by proposal kind']")).toBeNull();

    await act(async () => root.unmount());
    root = createRoot(container);
    access.next = { receive: false, correct: false, service: true, count: false, collection: false };
    await renderToday();
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector("a[href^='/pilot/receiving']")).toBeNull();
    expect(container.querySelector("a[href^='/pilot/discovery']")?.textContent).toBe("Look up wine in stock");
    expect(container.querySelector("a[href^='/pilot/purchasing']")?.textContent).toBe("See what is running low");
  });

  it("links to Purchasing at the venue the server chose when the address names none", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => (url.includes("kind=count.commit")
      ? Promise.resolve(json(200, { scope, proposals: [], skipped: 0 }))
      : Promise.resolve(json(200, { scope, proposals: [] })))));
    await act(async () => { root.render(<TodayClient />); });
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector("a[href^='/pilot/purchasing']")?.getAttribute("href"))
      .toBe(`/pilot/purchasing?businessId=${scope.businessId}&venueId=${scope.venueId}`);
  });

  it("hides confirm and reject from someone known to lack receiving, keeps them when access is unknown, and skips filters for a short list", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => (url.includes("kind=count.commit")
      ? Promise.resolve(json(200, { scope, proposals: [], skipped: 0 }))
      : Promise.resolve(json(200, { scope, proposals: [proposalView({ id: id(40), status: "pending" })] })))));
    await renderToday();
    expect(findButton("Confirm receipt")).toBeDefined();
    expect(container.querySelector("[aria-label='Filter by proposal kind']")).toBeNull();
    expect(container.querySelector("#today-waiting-heading")?.textContent).toBe("Needs a decision");

    await act(async () => root.unmount());
    root = createRoot(container);
    access.next = { receive: false, correct: true, service: true, count: true, collection: false };
    await renderToday();
    await act(async () => { await Promise.resolve(); });
    expect(findButton("Confirm receipt")).toBeUndefined();
    expect(findButton("Reject")).toBeUndefined();
    expect(container.textContent).toContain("Someone with receiving access confirms or rejects this.");
  });

  it("keeps showing loading until access is known, so no action appears and then vanishes", async () => {
    let release: () => void = () => undefined;
    accessGate.hold = new Promise<void>((resolve) => { release = resolve; });
    access.next = { receive: false, correct: false, service: true, count: false, collection: false };
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => (url.includes("kind=count.commit")
      ? Promise.resolve(json(200, { scope, proposals: [], skipped: 0 }))
      : Promise.resolve(json(200, { scope, proposals: [proposalView({ id: id(50), status: "pending" })] })))));
    await renderToday();
    expect(container.textContent).toContain("Loading today…");
    expect(findButton("Confirm receipt")).toBeUndefined();
    await act(async () => { release(); await Promise.resolve(); });
    expect(container.textContent).not.toContain("Loading today…");
    expect(findButton("Confirm receipt")).toBeUndefined();
    expect(container.textContent).toContain("Someone with receiving access confirms or rejects this.");
  });

  it("passes the count grant to count reviews", async () => {
    access.next = { receive: true, correct: true, service: true, count: false, collection: false };
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => (url.includes("kind=count.commit")
      ? Promise.resolve(json(200, { scope, proposals: [countProposalSummary({ id: id(60), status: "pending" })], skipped: 0 }))
      : Promise.resolve(json(200, { scope, proposals: [] })))));
    await renderToday();
    await act(async () => { await Promise.resolve(); });
    expect(findButton("Confirm count")).toBeUndefined();
    expect(container.textContent).toContain("Someone with count access confirms or rejects this.");
  });

  it("says older items may be waiting when a list comes back full", async () => {
    const full = Array.from({ length: 100 }, (_, n) => proposalView({ id: id(1000 + n), status: "executed", result: executedResult() }));
    let proposals = full;
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => (url.includes("kind=count.commit")
      ? Promise.resolve(json(200, { scope, proposals: [], skipped: 0 }))
      : Promise.resolve(json(200, { scope, proposals })))));
    await renderToday();
    expect(container.textContent).toContain("so older items may still be waiting");
    expect(container.querySelector("[role='status']")?.textContent).toBe("None of the newest items needs a decision.");
    expect(container.textContent).not.toContain("Nothing needs a decision.");
    await act(async () => root.unmount());
    root = createRoot(container);
    proposals = full.slice(1);
    await renderToday();
    expect(container.textContent).not.toContain("so older items may still be waiting");
  });

  it("keeps the filters on screen while one is active, even when the list shrinks", async () => {
    let proposals = [1, 2, 3, 4].map((n) => proposalView({ id: id(70 + n), status: "pending" }));
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => (url.includes("kind=count.commit")
      ? Promise.resolve(json(200, { scope, proposals: [], skipped: 0 }))
      : Promise.resolve(json(200, { scope, proposals })))));
    await renderToday();
    await typeSearch("no such wine");
    proposals = proposals.slice(0, 1);
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:proposal-changed", { detail: scope })); });
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector("input[type='search']")).not.toBeNull();
    await typeSearch("");
    expect(container.querySelector("input[type='search']")).toBeNull();
    expect(cardOrder()).toEqual([id(71)]);
  });

  it("stops waiting for a stalled access read", async () => {
    vi.useFakeTimers();
    try {
      accessGate.hold = new Promise<void>(() => undefined);
      vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => (url.includes("kind=count.commit")
        ? Promise.resolve(json(200, { scope, proposals: [], skipped: 0 }))
        : Promise.resolve(json(200, { scope, proposals: [proposalView({ id: id(80), status: "pending" })] })))));
      await renderToday();
      expect(container.textContent).toContain("Loading today…");
      await act(async () => { await vi.advanceTimersByTimeAsync(ACCESS_READ_MS); });
      expect(container.textContent).not.toContain("Loading today…");
      expect(findButton("Confirm receipt")).toBeDefined();
    } finally { vi.useRealTimers(); }
  });
});

describe("links out of Today", () => {
  const heard = vi.fn();
  const keep = (event: Event) => { heard((event as CustomEvent).detail); event.preventDefault(); };
  beforeEach(() => { heard.mockReset(); });
  afterEach(() => window.removeEventListener("terroir:workspace-navigation", keep));
  const press = (link: Element, init: MouseEventInit = {}) => { const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init }); link.dispatchEvent(event); return event; };
  async function checkLink(link: Element, href: string) {
    window.addEventListener("terroir:workspace-navigation", keep);
    expect(press(link, { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(heard).not.toHaveBeenCalled();
    expect(press(link).defaultPrevented).toBe(true);
    expect(heard).toHaveBeenCalledExactlyOnceWith({ destination: href });
  }

  it("asks before Sign in leaves for home", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => json(401, {})));
    await renderToday();
    await checkLink(container.querySelector("a[href='/pilot']")!, "/pilot");
  });

  it("asks before a venue choice opens", async () => {
    const choice = { businessId: BUSINESS, venueId: VENUE, businessName: "Synthetic Bistro", venueName: "Dining room" };
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => json(409, { code: "pilot_context_required", contexts: [choice] })));
    await renderToday();
    const href = `/pilot/today?businessId=${encodeURIComponent(BUSINESS)}&venueId=${encodeURIComponent(VENUE)}`;
    await checkLink(container.querySelector(`a[href="${href}"]`)!, href);
  });
});
