import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { id, scope } from "@/domains/custody/fixtures.test-helper";
import type { ExactPackageBottlesResponse, PagedStockItem, PagedStockResponse } from "@/domains/custody/stock-page";
import ServicePage from "./page";
import { ServiceExtras } from "./service-extras";

vi.mock("motion/react", () => {
  const el = (tag: string) => function MockMotion(props: Record<string, unknown>) {
    const { children, initial: _i, layout: _l, layoutId: _id, layoutDependency: _d, animate: _a, transition: _t, whileTap: _w, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: el("button"), section: el("section"), span: el("span") } };
});

vi.mock("./service-client", () => ({
  ServiceClient: () => createElement("div", { "data-testid": "service-client-stub" }, "Service workspace"),
}));

const ACTOR_USER_ID = id(90);
const FP_1 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const LOT_ID = id(201);
const PLACE_ID = id(301);
const WINE_ID = id(501);
const PACKAGE_ID = id(601);
const EXACT_BOTTLE_ID = id(801);

const ITEM: PagedStockItem = {
  key: `3:${LOT_ID}:${PLACE_ID}:sealed`,
  kind: "group",
  lotId: LOT_ID,
  custodyLocationId: PLACE_ID,
  locationLabel: "Vault A",
  identity: {
    wineId: WINE_ID,
    packageId: PACKAGE_ID,
    producerName: "Domaine Terroir",
    wineName: "Grand Cru",
    vintageKind: "year",
    vintageYear: 2020,
    volumeMl: 750,
  },
  status: "sealed",
  bottleCount: 18,
  remainingMl: 750,
  capturedCapacityMl: 750,
  representativeBottleId: id(401),
  isDisplayRepresentativeOnly: true,
};

const PAGE_RESPONSE: PagedStockResponse = {
  mode: "paged",
  actorUserId: ACTOR_USER_ID,
  scope,
  context: { businessName: "Cellar Co", venueName: "Main Cellar" },
  fingerprint: FP_1,
  staleFingerprint: false,
  items: [ITEM],
  nextCursor: null,
  totalSummaryRows: 14_200,
  asOf: "2026-10-16T12:00:00.000Z",
};

const EXACT_RESPONSE: ExactPackageBottlesResponse = {
  mode: "paged",
  detail: "exact-bottles",
  actorUserId: ACTOR_USER_ID,
  scope,
  packageId: PACKAGE_ID,
  placeId: PLACE_ID,
  limit: 25,
  hasMore: false,
  nextAfterBottleId: null,
  asOf: "2026-10-16T12:00:00.000Z",
  bottles: [{
    bottleId: EXACT_BOTTLE_ID,
    lotId: LOT_ID,
    custodyLocationId: PLACE_ID,
    locationLabel: "Vault A",
    status: "open",
    remainingMl: 600,
    capturedCapacityMl: 750,
    stateVersion: 2,
    identity: ITEM.identity,
    isDisplayRepresentativeOnly: false,
  }],
};

let root: Root;
let container: HTMLDivElement;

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

function stubAuthorizedFetch() {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const params = new URL(url, "http://localhost").searchParams;
    if (params.get("packageId") === PACKAGE_ID) return Response.json(EXACT_RESPONSE);
    return Response.json(PAGE_RESPONSE);
  }));
}

describe("ServiceExtras on /pilot/service", () => {
  it("mounts both StockBrowserPanel and WeightPourReviewCard via /pilot/service page and computes live pours", async () => {
    stubAuthorizedFetch();
    const element = await ServicePage({
      searchParams: Promise.resolve({ businessId: scope.tenantId, venueId: scope.venueId }),
    });

    await act(async () => { root.render(element); });
    await act(async () => { await Promise.resolve(); });

    expect(container.querySelector('[aria-label="Cellar stock browser"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Weight-based pour review"]')).not.toBeNull();
    expect(container.textContent).toContain("Browse cellar stock");
    expect(container.textContent).toContain("14200");
    expect(container.textContent).toContain("Scale weight review");

    const weightInput = container.querySelector<HTMLInputElement>('[aria-label="Weight-based pour review"] input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(weightInput, "1094");
      weightInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { await Promise.resolve(); });

    expect(container.textContent).toContain("Proposed pour: 150 ml");
    const applyButton = [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Apply 150 ml pour")!;
    await act(async () => { applyButton.click(); });
    expect(container.textContent).toContain("Manual pour ready for Service form: 150 ml");

    const inspectBtn = [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Inspect exact bottles")!;
    await act(async () => { inspectBtn.click(); });
    const selectBtn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(EXACT_BOTTLE_ID.slice(-8)))!;
    await act(async () => { selectBtn.click(); });
    expect(container.textContent).toContain("Domaine Terroir · Grand Cru (Vault A)");
  });

  it("fails closed and renders neither panel when signed out or denied", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ message: "Sign in required." }, { status: 401 })));
    await act(async () => {
      root.render(<ServiceExtras initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />);
    });
    expect(container.querySelector('[aria-label="Cellar stock browser"]')).toBeNull();
    expect(container.querySelector('[aria-label="Weight-based pour review"]')).toBeNull();
  });
});
