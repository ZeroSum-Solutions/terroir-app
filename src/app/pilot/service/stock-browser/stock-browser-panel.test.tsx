import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { id, scope } from "@/domains/custody/fixtures.test-helper";
import type { ExactPackageBottlesResponse, PagedStockItem, PagedStockResponse } from "@/domains/custody/stock-page";
import { StockBrowserPanel } from "./stock-browser-panel";

vi.mock("motion/react", () => {
  const el = (tag: string) => function MockMotion(props: Record<string, unknown>) {
    const { children, initial: _i, layout: _l, layoutId: _id, layoutDependency: _d, animate: _a, transition: _t, whileTap: _w, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: el("button"), section: el("section"), span: el("span") } };
});

const ACTOR_USER_ID = id(90);
const FP_1 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const FP_2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function makeItem(n: number, overrides: Partial<PagedStockItem> = {}): PagedStockItem {
  const lotId = id(200 + n), placeId = id(300 + n), repId = id(400 + n);
  return {
    key: `3:${lotId}:${placeId}:sealed`, kind: "group", lotId, custodyLocationId: placeId, locationLabel: `Vault ${n}`,
    identity: { wineId: id(500 + n), packageId: id(600 + n), producerName: `Producer ${n}`, wineName: `Cuvee ${n}`, vintageKind: "year", vintageYear: 2018 + n, volumeMl: 750 },
    status: "sealed", bottleCount: 12, remainingMl: 750, capturedCapacityMl: 750, representativeBottleId: repId, isDisplayRepresentativeOnly: true,
    ...overrides,
  };
}

function makePage(overrides: Partial<PagedStockResponse> = {}): PagedStockResponse {
  return {
    mode: "paged", actorUserId: ACTOR_USER_ID, scope, context: { businessName: "Cellar Co", venueName: "Main" },
    fingerprint: FP_1, staleFingerprint: false, items: [makeItem(1)], nextCursor: null, totalSummaryRows: 12_400,
    asOf: "2026-10-16T12:00:00.000Z", ...overrides,
  };
}

function makeExactResponse(
  item: PagedStockItem,
  bottleIds: string[],
  nextAfterBottleId: string | null = null,
): ExactPackageBottlesResponse {
  return {
    mode: "paged", detail: "exact-bottles", actorUserId: ACTOR_USER_ID, scope, packageId: item.identity.packageId,
    placeId: item.custodyLocationId, limit: 25, hasMore: nextAfterBottleId !== null, nextAfterBottleId,
    asOf: "2026-10-16T12:00:00.000Z",
    bottles: bottleIds.map((bottleId, idx) => ({
      bottleId, lotId: item.lotId, custodyLocationId: item.custodyLocationId, locationLabel: item.locationLabel,
      status: idx === 0 ? "open" : "sealed", remainingMl: idx === 0 ? 450 : 750, capturedCapacityMl: 750,
      stateVersion: 1 + idx, identity: item.identity, isDisplayRepresentativeOnly: false,
    })),
  };
}

let root: Root, container: HTMLDivElement;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({
    matches: true, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const findButton = (label: string) => {
  const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find((btn) => btn.textContent?.trim() === label);
  if (!found) throw new Error(`Button not found: ${label}`);
  return found;
};
const clickButton = (label: string) => act(async () => { findButton(label).click(); });

describe("StockBrowserPanel", () => {
  it("loads pages and traverses Next and Previous with cursor and expectedFingerprint", async () => {
    const item1 = makeItem(1), item2 = makeItem(2);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const params = new URL(url, "http://localhost").searchParams;
      expect(params.get("mode")).toBe("paged");
      if (params.get("cursor") === "cur.page2") {
        expect(params.get("expectedFingerprint")).toBe(FP_1);
        return Response.json(makePage({ items: [item2], nextCursor: null }));
      }
      return Response.json(makePage({ items: [item1], nextCursor: "cur.page2" }));
    }));

    await act(async () => { root.render(<StockBrowserPanel actorUserId={ACTOR_USER_ID} scope={scope} onSelectBottle={vi.fn()} />); });
    expect(container.textContent).toContain("Cuvee 1");
    expect(container.textContent).toContain("12400");
    expect(findButton("Previous page").getAttribute("aria-disabled")).toBe("true");

    await clickButton("Next page");
    expect(container.textContent).toContain("Cuvee 2");
    expect(findButton("Next page").getAttribute("aria-disabled")).toBe("true");

    await clickButton("Previous page");
    expect(container.textContent).toContain("Cuvee 1");
  });

  it.each([["on one page", false], ["on separate pages", true]])("does not read as twice the sealed stock when a tracked lot's two rows are %s", async (_where, split) => {
    const group = makeItem(1, { bottleCount: 6, locationLabel: "Rack 1" });
    const lot = makeItem(1, { key: `1:${group.lotId}:${id(700)}`, kind: "lot", bottleCount: 6, locationLabel: "Rack 1", representativeBottleId: null });
    const open = makeItem(2, { key: `2:${id(402)}`, kind: "open", status: "open", bottleCount: 1, remainingMl: 450 });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const second = new URL(url, "http://localhost").searchParams.get("cursor") === "cur.page2";
      return Response.json(makePage(!split ? { items: [lot, open, group] } : second ? { items: [group] } : { items: [lot, open], nextCursor: "cur.page2" }));
    }));
    await act(async () => { root.render(<StockBrowserPanel actorUserId={ACTOR_USER_ID} scope={scope} />); });
    const seen = [...container.querySelectorAll("li")].map((row) => row.textContent ?? "");
    if (split) { await clickButton("Next page"); seen.push(...[...container.querySelectorAll("li")].map((row) => row.textContent ?? "")); }
    expect(seen).toHaveLength(3);
    const sealed = seen.filter((text) => text.includes("Rack 1"));
    expect(sealed.filter((text) => text.includes("count them once"))).toHaveLength(1);
    expect(sealed.find((text) => text.includes("count them once"))).toContain("6 sealed bottles tracked one by one");
    expect(sealed.filter((text) => text.includes("Rack 1 · sealed"))).toHaveLength(1);
    expect(seen.find((text) => text.includes("Cuvee 2"))).not.toContain("count them once");
  });

  it("searches across pages including an empty scanned window with nextCursor", async () => {
    const itemMatch = makeItem(3, { identity: { ...makeItem(3).identity, producerName: "Chateau Margaux", wineName: "Grand Vin" } });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const params = new URL(url, "http://localhost").searchParams;
      if (params.get("query") === "Margaux") {
        return Response.json(params.get("cursor") === "search.p2"
          ? makePage({ items: [itemMatch], nextCursor: null })
          : makePage({ items: [], nextCursor: "search.p2" }));
      }
      return Response.json(makePage({ items: [makeItem(1)], nextCursor: null }));
    }));

    await act(async () => { root.render(<StockBrowserPanel actorUserId={ACTOR_USER_ID} scope={scope} onSelectBottle={vi.fn()} />); });
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(input.className).toContain("min-h-11");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Margaux");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });

    expect(container.textContent).toContain("No matches on this scanned page");
    await clickButton("Next page");
    expect(container.textContent).toContain("Grand Vin");
    expect(container.textContent).toContain("Chateau Margaux");
  });

  it("requires explicit Inspect exact bottles drilldown before invoking onSelectBottle", async () => {
    const item = makeItem(1), exactBottleA = id(801), exactBottleB = id(802), onSelectBottle = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const params = new URL(url, "http://localhost").searchParams;
      return Response.json(params.get("packageId") === item.identity.packageId
        ? makeExactResponse(item, [exactBottleA, exactBottleB])
        : makePage({ items: [item], nextCursor: null }));
    }));

    await act(async () => { root.render(<StockBrowserPanel actorUserId={ACTOR_USER_ID} scope={scope} onSelectBottle={onSelectBottle} />); });
    expect(container.textContent).toContain("Display sample only");
    expect(onSelectBottle).not.toHaveBeenCalled();

    await clickButton("Inspect exact bottles");
    expect(container.textContent).toContain(exactBottleA);
    expect(container.textContent).toContain(exactBottleB);
    expect(onSelectBottle).not.toHaveBeenCalled();

    await clickButton(`Select exact bottle · ${exactBottleB.slice(-8)}`);
    expect(onSelectBottle).toHaveBeenCalledTimes(1);
    expect(onSelectBottle).toHaveBeenCalledWith(exactBottleB);
  });

  it("loads bottle #26+ via Load more bottles using afterBottleId and lets operator select it", async () => {
    const item = makeItem(1, { bottleCount: 28 }), onSelectBottle = vi.fn();
    const allBottles = Array.from({ length: 28 }, (_, idx) => id(900 + idx));
    const page1Ids = allBottles.slice(0, 25);
    const page2Ids = allBottles.slice(25);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const params = new URL(url, "http://localhost").searchParams;
      if (params.get("packageId") === item.identity.packageId) {
        if (params.get("afterBottleId") === page1Ids[24]) return Response.json(makeExactResponse(item, page2Ids, null));
        return Response.json(makeExactResponse(item, page1Ids, page1Ids[24]));
      }
      return Response.json(makePage({ items: [item], nextCursor: null }));
    }));

    await act(async () => { root.render(<StockBrowserPanel actorUserId={ACTOR_USER_ID} scope={scope} onSelectBottle={onSelectBottle} />); });
    await clickButton("Inspect exact bottles");
    expect(container.textContent).toContain(page1Ids[24]);
    expect(container.textContent).not.toContain(page2Ids[2]);

    await clickButton("Load more bottles");
    expect(container.textContent).toContain(page2Ids[2]);
    expect([...container.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Load more bottles")).toBe(false);

    await clickButton(`Select exact bottle · ${page2Ids[2].slice(-8)}`);
    expect(onSelectBottle).toHaveBeenCalledTimes(1);
    expect(onSelectBottle).toHaveBeenCalledWith(page2Ids[2]);
  });

  it("shows stale-fingerprint Refresh from page 1 banner and cleanly restarts", async () => {
    const item1 = makeItem(1), itemFresh = makeItem(4, { identity: { ...makeItem(4).identity, wineName: "Fresh Cuvee" } });
    let phase = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const params = new URL(url, "http://localhost").searchParams;
      if (params.get("cursor") === "cur.stale") {
        phase = 1;
        return Response.json(makePage({ fingerprint: FP_2, staleFingerprint: true, items: [], nextCursor: null }));
      }
      if (phase === 1) {
        expect(params.get("cursor")).toBeNull();
        expect(params.get("expectedFingerprint")).toBeNull();
        return Response.json(makePage({ fingerprint: FP_2, items: [itemFresh], nextCursor: null }));
      }
      return Response.json(makePage({ items: [item1], nextCursor: "cur.stale" }));
    }));

    await act(async () => { root.render(<StockBrowserPanel actorUserId={ACTOR_USER_ID} scope={scope} onSelectBottle={vi.fn()} />); });
    await clickButton("Next page");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Cellar stock changed while browsing");
    expect(findButton("Next page").getAttribute("aria-disabled")).toBe("true");

    await clickButton("Refresh from page 1");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain("Fresh Cuvee");
  });

  it("handles unavailable errors with retry recovery, plus signed-out and denied responses", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      calls += 1;
      if (calls === 1) return Response.json({ message: "Stock is temporarily unavailable." }, { status: 503 });
      return Response.json(makePage({ items: [makeItem(1)], nextCursor: null }));
    }));

    await act(async () => { root.render(<StockBrowserPanel actorUserId={ACTOR_USER_ID} scope={scope} onSelectBottle={vi.fn()} />); });
    expect(container.textContent).toContain("Stock is temporarily unavailable.");
    await clickButton("Retry");
    expect(container.textContent).toContain("Cuvee 1");

    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ message: "Sign in required." }, { status: 401 })));
    await act(async () => { root.render(<StockBrowserPanel actorUserId={id(91)} scope={scope} onSelectBottle={vi.fn()} />); });
    expect(container.textContent).toContain("Sign in required");

    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ message: "Denied" }, { status: 403 })));
    await act(async () => { root.render(<StockBrowserPanel actorUserId={id(92)} scope={scope} onSelectBottle={vi.fn()} />); });
    expect(container.textContent).toContain("Stock access is not assigned");
  });
});
