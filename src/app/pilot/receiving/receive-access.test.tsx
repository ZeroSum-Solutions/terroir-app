import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { announcePilotSessionChange } from "@/lib/pilot/navigation-events";
import { confirmDeliveryRow, emptyDelivery, newDeliveryRow, zeroDeliveryRow, type DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { deliveryRow } from "@/domains/pilot/receiving/delivery.fixtures.test-helper";
import { readDeliveryDraftSnapshot, saveDeliveryDraftAgainst } from "@/domains/pilot/receiving/delivery-storage";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const access = vi.hoisted(() => ({ next: async (): Promise<{ canReceive: boolean; canCorrect: boolean }> => ({ canReceive: true, canCorrect: true }) }));
vi.mock("./receive-access-api", () => ({ loadReceiveAccess: () => access.next() }));
vi.mock("./cost-api", async (original) => ({ ...await original<typeof import("./cost-api")>(), loadCostPermission: async () => false }));
vi.mock("motion/react", () => { const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) { const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency, animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props; return createElement(tag, dom, children as ReactNode); }; return { motion: { button: element("button"), section: element("section"), span: element("span") } }; });

const { ReceivingClient } = await import("./receiving-client");
const { ACCESS_READ_MS } = await import("./receive-access");

const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previous = env.IS_REACT_ACT_ENVIRONMENT;
const roots: Root[] = [];
const SCOPE = {
  actorUserId: "10000000-0000-4000-8000-000000000001", businessId: "10000000-0000-0000-0000-000000000002", businessName: "Business A",
  venueId: "20000000-0000-0000-0000-000000000001", venueName: "A venue with a very long name that must wrap on a phone screen", role: "staff",
};

beforeAll(() => { env.IS_REACT_ACT_ENVIRONMENT = true; });
afterAll(() => { env.IS_REACT_ACT_ENVIRONMENT = previous; });
beforeEach(() => { vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true }); localStorage.clear(); sessionStorage.clear(); vi.stubGlobal("fetch", vi.fn(async () => Response.json({ scope: SCOPE, catalog: [] }))); });
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function mount() {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<ReceivingClient />));
  return container;
}

const PARTITION = { actorUserId: SCOPE.actorUserId, businessId: SCOPE.businessId, venueId: SCOPE.venueId };
const KEY = "60000000-0000-4000-8000-00000000000a";
const startedRow = () => newDeliveryRow(KEY, 1, "Foucault", "INV-42");
function keepRow(row: DeliveryRow) {
  const snapshot = readDeliveryDraftSnapshot(PARTITION, () => crypto.randomUUID());
  expect(saveDeliveryDraftAgainst(snapshot, { ...emptyDelivery(PARTITION), rows: [row], activeRowId: null })).not.toBeNull();
}

describe("receiving access", () => {
  it("offers no receiving form to someone the server would refuse, and points to what they can do", async () => {
    access.next = async () => ({ canReceive: false, canCorrect: false });
    const container = await mount();
    expect(container.querySelector("#receiving-query")).toBeNull();
    expect(container.querySelector("[data-pilot-receiving-search]")).toBeNull();
    expect(container.textContent).toContain("Receiving isn’t part of your role here");
    expect(container.textContent).not.toContain("Past receipts and corrections");
    const links = [...container.querySelectorAll<HTMLAnchorElement>("a")].map((link) => link.getAttribute("href"));
    expect(links).toEqual([`/pilot/today?businessId=${SCOPE.businessId}&venueId=${SCOPE.venueId}`, `/pilot/discovery?businessId=${SCOPE.businessId}&venueId=${SCOPE.venueId}`]);
    expect(container.querySelector("[data-pilot-receiving-no-receive] p")?.className).toContain("break-words");
  });

  it("keeps corrections for someone who may correct but not receive", async () => {
    access.next = async () => ({ canReceive: false, canCorrect: true });
    const container = await mount();
    expect(container.querySelector("#receiving-query")).toBeNull();
    expect(container.textContent).toContain("review and correct past receipts");
    expect([...container.querySelectorAll("button")].some((button) => button.textContent === "Past receipts and corrections")).toBe(true);
  });

  it("keeps the form when the access read fails: the server still decides", async () => {
    access.next = async () => { throw new Error("history_unavailable"); };
    const container = await mount();
    expect(container.querySelector("#receiving-query")).not.toBeNull();
  });

  it("shows nothing to act on while access is still being read", async () => {
    access.next = () => new Promise(() => undefined);
    const container = await mount();
    expect(container.querySelector("#receiving-query")).toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Checking your access…");
  });

  it("does not reopen the form for a finished delivery once receiving access has ended", async () => {
    keepRow(zeroDeliveryRow(confirmDeliveryRow(deliveryRow({ accepted: "0", excluded: "5" }))));
    access.next = async () => ({ canReceive: false, canCorrect: false });
    const container = await mount();
    expect(container.querySelector("[data-pilot-receiving-no-receive]")).not.toBeNull();
    expect(container.querySelector("#receiving-query")).toBeNull();
    expect(container.textContent).not.toContain("is kept in this browser");
  });

  it("says an unfinished delivery is kept, without offering to continue it", async () => {
    keepRow(startedRow());
    access.next = async () => ({ canReceive: false, canCorrect: false });
    const container = await mount();
    expect(container.querySelector("#receiving-query")).toBeNull();
    expect(container.textContent).toContain("The delivery you started is kept in this browser");
    expect(readDeliveryDraftSnapshot(PARTITION, () => crypto.randomUUID()).value.rows).toHaveLength(1);
  });

  it("stops waiting for a stalled access read and leaves the decision to the server", async () => {
    vi.useFakeTimers();
    try {
      access.next = () => new Promise(() => undefined);
      const container = await mount();
      expect(container.querySelector("#receiving-query")).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(ACCESS_READ_MS); });
      expect(container.querySelector("#receiving-query")).not.toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("reads access again after a session change for the same person and venue", async () => {
    access.next = async () => ({ canReceive: true, canCorrect: true });
    const container = await mount();
    expect(container.querySelector("#receiving-query")).not.toBeNull();
    let answer: (value: { canReceive: boolean; canCorrect: boolean }) => void = () => undefined;
    access.next = () => new Promise((resolve) => { answer = resolve; });
    await act(async () => { announcePilotSessionChange(); });
    await act(async () => { await Promise.resolve(); });
    // The earlier "yes" is not shown while the new answer is on its way.
    expect(container.querySelector("#receiving-query")).toBeNull();
    await act(async () => { answer({ canReceive: false, canCorrect: false }); });
    expect(container.querySelector("[data-pilot-receiving-no-receive]")).not.toBeNull();
  });
});
