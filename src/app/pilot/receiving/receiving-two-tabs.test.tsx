import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("./receive-access-api", async (original) => ({ ...await original<typeof import("./receive-access-api")>(), loadReceiveAccess: async () => ({ canReceive: true, canCorrect: true }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/receiving", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn() }) }));
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { scopeStorageKey } from "@/domains/pilot/receiving/review-draft";
import { renderToStaticMarkup } from "react-dom/server";
import { ReceiptForm } from "./receiving-results";
import { receivingTabs, type Tab } from "./receiving-tabs.test-helper";
import { testPartition, testScope, unavailable, type CostWrite } from "./receiving-server.test-helper";

let web: ReturnType<typeof receivingTabs>;
beforeEach(() => { web = receivingTabs(); web.start(); });
afterEach(async () => { vi.restoreAllMocks(); await web.stop(); });

const listKey = scopeStorageKey(testPartition, "delivery");
const storedRow = () => (JSON.parse(localStorage.getItem(listKey)!) as { rows: { status: string; operationKey: string }[] }).rows[0];
const sentCosts = () => [...web.server.ledger.values()].map((entry) => (JSON.parse(entry.canonical) as { cost?: object }).cost ?? null);
/** The ledger is out of reach for the first try, so the receipt is prepared with its cost and nothing is in stock. */
async function preparedOnly(tab: Tab) {
  web.server.before = (path) => path === "" ? unavailable() : undefined;
  await web.save(tab); web.server.before = null;
  expect(web.server.open()?.state).toBe("prepared"); expect(web.inStock()).toBe(0);
}
/** The server does what was asked, but the answer never arrives. */
const losingAnswerTo = (action: CostWrite["action"]) => {
  web.server.before = (path, body) => {
    if (path !== "/cost-draft" || body?.action !== action) return undefined;
    web.server.write(body as CostWrite); return unavailable();
  };
};
const discard = async (tab: Tab) => { await act(async () => { await tab.v.cost.abandon(); }); await web.wait(); };

describe("a cost that was discarded where another tab can't see it", () => {
  async function discardedWithoutAnAnswer() {
    const first = await web.open(); await web.row(first, "Red", "6", "INV-7"); await web.price(first, "12");
    const second = await web.open();
    await preparedOnly(first); losingAnswerTo("abandon"); await discard(first); web.server.before = null;
    expect(web.server.open()).toBeNull(); expect(storedRow().status).toBe("prepared");
    return second;
  }
  it("opens the stored row again before it forgets the cost", async () => {
    await discardedWithoutAnAnswer(); await web.closeAll();
    const again = await web.open();
    expect(storedRow().status).toBe("review"); expect(again.v.notice).toContain("past receipts");
    await web.save(again); expect(web.inStock()).toBe(0);
  });
  it("never sends the receipt without it after a tab with an older list let go of the cost", async () => {
    const second = await discardedWithoutAnAnswer();
    await act(async () => second.v.cost.setAmount("13")); await act(async () => second.v.cost.setConfirmed(true)); await web.wait();
    await act(async () => { await second.v.cost.retryRetention(); }); await web.wait();
    await web.save(second); expect(web.inStock()).toBe(0);
    await web.closeAll(); const again = await web.open();
    await web.save(again); expect(web.inStock()).toBe(0); expect(again.v.delivery.row?.status).toBe("review");
  });
});

describe("a cost added in another tab", () => {
  async function twoTabs() {
    const first = await web.open(); await web.row(first, "Red", "6", "INV-7");
    const second = await web.open(); expect(second.v.delivery.row?.confirmedRevision).toBe(second.v.delivery.row?.revision);
    await web.price(first, "12"); expect(web.server.open()?.state).toBe("draft"); expect(second.v.cost.draft).toBeNull();
    return { first, second };
  }
  it("is not left behind when this tab saves the receipt", async () => {
    const { first, second } = await twoTabs(); await web.save(second);
    expect(sentCosts()).toEqual([]); expect(second.v.notice).toContain("another tab"); expect(storedRow().status).toBe("review");
    await web.save(first); expect(sentCosts()).toEqual([expect.objectContaining({ costMinor: "1200" })]);
  });
  it("is not left behind when this tab saves the list", async () => {
    const { first, second } = await twoTabs();
    await act(async () => { await second.v.saveList([second.v.delivery.draft!.rows[0].id]); }); await web.wait();
    expect(sentCosts()).toEqual([]); expect(second.v.listSave?.result?.stopped?.message).toContain("another tab"); expect(storedRow().status).toBe("review");
    await web.save(first); expect(sentCosts()).toEqual([expect.objectContaining({ costMinor: "1200" })]);
  });
  it("does not hold up a different receipt", async () => {
    const { second } = await twoTabs();
    await act(async () => second.v.setQuery("White")); await act(async () => second.v.search({ preventDefault() {} } as never));
    await act(async () => { second.v.delivery.confirm(); }); await web.save(second);
    expect(sentCosts()).toEqual([null]);
  });
});

describe("a cost that another device discarded and replaced", () => {
  it("never puts the receipt in stock twice under its key, and never locks the row", async () => {
    const here = await web.open(); await web.row(here, "Red", "6", "INV-7"); await web.price(here, "12"); await preparedOnly(here);
    await web.closeAll();
    // The other device discards the cost, enters the right one for the same receipt and saves it.
    const old = web.server.open()!; web.server.write({ action: "abandon", id: old.id, expectedRevision: old.revision });
    const id = "10000000-0000-4000-8000-000000000999", draft = { ...old.draft, costAmount: "13" };
    web.server.write({ action: "save", id, expectedRevision: 0, draft });
    const cost = { ...(old.submission as { cost: object }).cost, costMinor: "1300" };
    const ready = web.server.write({ action: "prepare", id, expectedRevision: 1, submission: { ...old.submission!, cost } })!;
    await web.server.fetch("/api/pilot/receiving", { method: "POST", body: JSON.stringify({ ...ready.submission, costRecord: { id, revision: ready.revision } }) });
    expect(web.inStock()).toBe(1);
    const again = await web.open();
    expect(again.v.notice).toContain("past receipts"); expect(again.v.delivery.row?.status).toBe("review");
    await act(async () => { again.v.delivery.confirm(); }); await web.price(again, "13"); await web.save(again);
    expect(web.inStock()).toBe(1);
    await discard(again); expect(web.server.open()).toBeNull(); expect(again.v.delivery.row?.status).toBe("review");
  });
});

describe("a tick whose save is lost", () => {
  it.each(["never arrived", "arrived without an answer"])("does not lock the receipt or drop the cost: it %s", async (how) => {
    const tab = await web.open(); await web.row(tab, "Red", "6", "INV-7");
    await act(async () => tab.v.cost.enable()); await act(async () => tab.v.cost.setAmount("12"));
    web.server.before = (path, body) => {
      if (path !== "/cost-draft" || !body) return undefined;
      if (how !== "never arrived") web.server.write(body as CostWrite);
      return new Promise<Response>(() => {});
    };
    await act(async () => { tab.v.cost.setConfirmed(true); void tab.v.confirm({ preventDefault() {} } as never); }); await web.wait();
    await web.closeAll(); web.server.before = null;
    const again = await web.open();
    expect(again.v.delivery.row?.status).toBe("review"); expect(web.inStock()).toBe(0);
  });
  /** The page closed after the row was frozen for the cost, before the server tied the two together. */
  async function frozenWithAnOpenCost() {
    const tab = await web.open(); await web.row(tab, "Red", "6", "INV-7"); await web.price(tab, "12");
    web.server.before = (path, body) => path === "/cost-draft" && body?.action === "prepare" ? new Promise<Response>(() => {}) : undefined;
    await act(async () => { void tab.v.confirm({ preventDefault() {} } as never); }); await web.wait();
    await web.closeAll(); web.server.before = null;
    const again = await web.open(); expect(storedRow().status).toBe("prepared"); expect(again.v.cost.draft).toMatchObject({ costAmount: "12", costConfirmed: false });
    return again;
  }
  const tickLocked = (tab: Tab) => {
    const host = document.createElement("div"); host.innerHTML = renderToStaticMarkup(<ReceiptForm receiving={tab.v} scope={testScope as never} rowLocked headingRef={{ current: null }} onConfirm={() => {}} />);
    const tick = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((box) => box.parentElement!.textContent!.includes("cost and currency are right"))!;
    return tick.disabled || tick.closest("fieldset")!.disabled;
  };
  it("lets a receipt that is locked with an open cost be ticked and sent with it", async () => {
    const again = await frozenWithAnOpenCost(); expect(tickLocked(again)).toBe(false);
    await act(async () => again.v.cost.setConfirmed(true)); await web.wait(); await web.save(again);
    expect(sentCosts()).toEqual([expect.objectContaining({ costMinor: "1200" })]); expect(storedRow().status).toBe("recorded");
  });
  it("opens that receipt again when the cost is discarded instead", async () => {
    const again = await frozenWithAnOpenCost(); await discard(again);
    expect(again.v.delivery.row?.status).toBe("review"); expect(web.server.open()).toBeNull();
  });
  it("keeps the price locked once it is tied to the receipt", async () => {
    const tab = await web.open(); await web.row(tab, "Red", "6", "INV-7"); await web.price(tab, "12"); await preparedOnly(tab);
    expect(tickLocked(tab)).toBe(true);
  });
});

describe("a receipt brought back on a new device", () => {
  it("is finished after the browser closed before its row was kept", async () => {
    const first = await web.open(); await web.row(first, "Red", "6", "INV-7"); await web.price(first, "12"); await preparedOnly(first);
    await web.closeAll(); web.browser();
    await web.open(); await web.closeAll();
    // Everything but the list was kept.
    localStorage.removeItem(listKey);
    const again = await web.open();
    expect(again.v.delivery.blocked).toBe(false); expect(again.v.delivery.row?.status).toBe("legacy_pending");
    await web.save(again); expect(sentCosts()).toEqual([expect.objectContaining({ costMinor: "1200" })]);
  });
  it("is checked again before it can be saved, once its cost is discarded there", async () => {
    const first = await web.open(); await web.row(first, "Red", "6", "INV-7"); await web.price(first, "12"); await preparedOnly(first);
    await web.closeAll(); web.browser();
    const there = await web.open(); expect(there.v.delivery.row?.status).toBe("legacy_pending"); await discard(there);
    expect(there.v.delivery.row).toMatchObject({ status: "review", confirmedRevision: null }); await web.save(there); expect(web.inStock()).toBe(0);
  });
});

describe("a first look for a cost that failed", () => {
  it("can be tried again without a reload once the browser lets go of a discarded cost", async () => {
    const first = await web.open(); await web.row(first, "Red", "6", "INV-7"); await web.price(first, "12"); await web.closeAll();
    const open = web.server.open()!; web.server.write({ action: "abandon", id: open.id, expectedRevision: open.revision });
    const store = localStorage; let stuck = true;
    vi.stubGlobal("localStorage", { getItem: store.getItem.bind(store), setItem: store.setItem.bind(store), removeItem: (name: string) => { if (!stuck) store.removeItem(name); } });
    const again = await web.open(); expect(again.v.cost.accessStatus()).toBe("unavailable");
    const look = async () => { await act(async () => { requestPilotVisibilityCheck(); }); await web.wait(); };
    await look(); expect(again.v.cost.accessStatus()).toBe("unavailable");
    stuck = false; await act(async () => { await again.v.retryCheckingAccess(); }); await web.wait();
    expect(again.v.cost.accessStatus()).toBe("verified"); expect(again.v.cost.blocked).toBe(false); expect(again.v.cost.draft).toBeNull();
  });
});
