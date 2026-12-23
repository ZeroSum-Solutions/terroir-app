import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("./receive-access-api", async (original) => ({ ...await original<typeof import("./receive-access-api")>(), loadReceiveAccess: async () => ({ canReceive: true, canCorrect: true }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/receiving", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn() }) }));
import { unavailable } from "./receiving-server.test-helper";
import { receivingTabs, submitEvent } from "./receiving-tabs.test-helper";

let web: ReturnType<typeof receivingTabs>;
beforeEach(() => { web = receivingTabs(); web.start(); });
afterEach(async () => { await web.stop(); });
/** Starts something whose answer is held back; `arrive` lets it come. */
async function late(start: () => Promise<unknown>, free: () => void) {
  let done: Promise<unknown> = Promise.resolve(); await act(async () => { done = start(); await new Promise((next) => setTimeout(next, 5)); });
  return async () => { await act(async () => { free(); await done; }); await web.wait(); };
}

describe("an answer that comes after another window sent the row", () => {
  it.each([true, false])("leaves the row frozen when the answer is that its earlier cost was given up, also for a row without a mark: %s", async (old) => {
    const first = await web.open(); await web.row(first, "Red", "6", "INV-7"); await web.price(first, "12");
    web.server.before = (path) => path === "" ? unavailable() : undefined; await web.save(first); web.server.before = null; await web.closeAll();
    if (old) for (const name of Object.keys(localStorage)) localStorage.setItem(name, localStorage.getItem(name)!.replace(/,"costRecordId":"[^"]+"/g, ""));
    const dropping = await web.open(), arrive = await late(() => dropping.v.cost.abandon(), web.hold((path, body) => path === "/cost-draft" && body?.action === "abandon"));
    const sender = await web.open(); expect(sender.v.delivery.draft?.rows).toMatchObject([{ status: "review" }]);
    await web.checked(sender, "6"); web.losing(); await web.save(sender); web.online(); expect(web.inStock()).toBe(1);
    await arrive(); await act(async () => dropping.v.resolveList("saved")); await web.wait();
    expect(dropping.v.delivery.draft?.rows).toMatchObject([{ status: "prepared" }]);
    await web.save(dropping); expect(web.inStock()).toBe(1); expect(dropping.v.recorded).not.toBeNull();
  });
  it("leaves the row frozen when the answer is that its open cost is kept", async () => {
    const first = await web.open(); await web.row(first, "Red", "6", "INV-7"); await web.price(first, "12"); await web.failingTie(first);
    const arrive = await late(() => first.v.cost.retryRetention(), web.hold((path, body) => path === "/cost-draft" && body?.action === "save"));
    const sender = await web.open(); await act(async () => sender.v.cost.setConfirmed(true)); await web.wait();
    web.losing(); await web.save(sender); web.online(); expect(web.inStock()).toBe(1);
    await arrive(); expect(first.v.delivery.draft?.rows).toMatchObject([{ status: "prepared" }]); await web.closeAll();
    const third = await web.open(); expect(third.v.delivery.draft?.rows).toMatchObject([{ status: "prepared" }]);
    await act(async () => third.v.search(submitEvent)); await web.save(third); expect(web.inStock()).toBe(1); expect(third.v.recorded).not.toBeNull();
  });
});

describe("a receipt that another browser sent under the row's first key", () => {
  it.each([["Red", 1], ["White", 2]])("comes back after its row was searched again for %s", async (wine, rows) => {
    const first = await web.open(); await web.row(first, "Red", "6", "INV-7"); await web.price(first, "12"); const back = web.browser();
    await web.closeAll(); const second = await web.open(); await web.checked(second, "6"); await act(async () => second.v.cost.setConfirmed(true)); await web.wait(); const away = web.browser();
    back(); const again = await web.open(); await act(async () => again.v.setQuery(wine)); await act(async () => again.v.search(submitEvent)); await web.wait(); const changed = web.browser();
    await act(async () => {}); away(); web.losing(); await web.save(second); web.online(); await web.closeAll(); localStorage.clear(); changed();
    const last = await web.open(); expect(last.v.delivery.blocked).toBe(false); expect(last.v.pending).not.toBeNull();
    expect(last.v.delivery.draft?.rows).toHaveLength(rows); expect(new Set(last.v.delivery.draft?.rows.map((row) => row.id)).size).toBe(rows);
    await web.save(last); expect(last.v.recorded).not.toBeNull(); expect(web.inStock()).toBe(1);
  });
});
