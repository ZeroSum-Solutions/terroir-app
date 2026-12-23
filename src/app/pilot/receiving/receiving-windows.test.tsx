import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("./receive-access-api", async (original) => ({ ...await original<typeof import("./receive-access-api")>(), loadReceiveAccess: async () => ({ canReceive: true, canCorrect: true }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/receiving", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn() }) }));
import { approvalGone, testPartition, unavailable } from "./receiving-server.test-helper";
import { readCostPointer } from "./cost-api";
import { receivingTabs, submitEvent } from "./receiving-tabs.test-helper";

let web: ReturnType<typeof receivingTabs>;
beforeEach(() => { web = receivingTabs(); web.start(); });
afterEach(async () => { await web.stop(); });

describe("a cost and its receipt, over reloads and windows", () => {
  it("asks for the tick again after a reload, so a tick that was taken back is never used", async () => {
    const first = await web.open(); await web.row(first, "Red", "6", "INV-7"); await web.price(first, "12");
    await act(async () => first.v.cost.setConfirmed(false)); await web.closeAll();
    const again = await web.open();
    expect(again.v.cost.draft).toMatchObject({ costAmount: "12", costConfirmed: false });
    expect(again.v.notice).toContain("tick that it is right");
    await web.save(again);
    expect(web.server.submissions).toEqual([]);
    await act(async () => again.v.cost.setConfirmed(true)); await web.wait(); await web.save(again);
    expect(web.server.submissions).toHaveLength(1);
  });
  it("leaves a row frozen that another window sent, when a cost typed here is discarded", async () => {
    const setup = await web.open(); await web.row(setup, "Red", "6", "INV-7"); await web.closeAll();
    const sender = await web.open(), typing = await web.open(); await web.price(typing, "15", false);
    await web.price(sender, "12"); web.losing(); await web.save(sender); web.online();
    await act(async () => typing.v.setPackageCount("7")); await act(async () => typing.v.resolveList("saved"));
    await act(async () => { await typing.v.cost.abandon(); });
    expect(typing.v.delivery.draft?.rows).toMatchObject([{ status: "prepared" }]);
    await web.save(typing); expect(typing.v.notice).toContain("with its cost in another window");
    await act(async () => { await typing.v.saveList(typing.v.delivery.draft!.rows.map((row) => row.id)); }); await web.wait();
    expect(typing.v.listSave?.result?.stopped).toMatchObject({ stuck: false, message: expect.stringContaining("with its cost in another window") });
    expect(web.server.submissions).toHaveLength(1);
  });
  it.each([["answered", false], ["never answered", true]])("takes back the receipt that a second browser sent, when it was %s", async (_name, lost) => {
    const first = await web.open(); await web.row(first, "Red", "6", "INV-7"); await web.price(first, "12"); await web.closeAll(); const back = web.browser();
    const second = await web.open(); await web.checked(second, "6"); await act(async () => second.v.cost.setConfirmed(true)); await web.wait();
    if (lost) web.losing(); await web.save(second); web.online(); expect(web.server.submissions).toHaveLength(1); await web.closeAll(); back();
    const again = await web.open();
    expect(again.v.delivery.blocked).toBe(false); expect(again.v.pending).not.toBeNull();
    expect(again.v.delivery.draft?.rows).toMatchObject([{ status: "legacy_pending", costRecordId: again.v.cost.record?.id }]);
    await web.save(again); expect(again.v.recorded).not.toBeNull(); expect(web.inStock()).toBe(1); expect(again.v.recoveryBlocked).toBe(false);
  });
  it("never sends a receipt without the cost that another window is saving it with", async () => {
    const setup = await web.open(); await web.row(setup, "Red", "6", "INV-7"); await web.closeAll();
    const saving = await web.open(), other = await web.open(); await web.price(saving, "12");
    let go = () => {}, done: Promise<unknown> = Promise.resolve(); const hold = new Promise<void>((free) => { go = free; });
    web.server.before = async (path) => { if (path === "/cost-permission") await hold; return undefined; };
    await act(async () => { done = saving.v.confirm(submitEvent); await new Promise((free) => setTimeout(free, 5)); }); web.server.before = null;
    await act(async () => other.v.setPackageCount("7")); await act(async () => other.v.resolveList("saved")); await web.save(other);
    expect(other.v.notice).toContain("with its cost in another window"); expect(web.server.submissions).toEqual([]);
    const reloaded = await web.open(); expect(reloaded.v.delivery.draft?.rows).toMatchObject([{ status: "prepared" }]);
    await act(async () => { go(); await done; }); await web.wait();
    expect(web.server.submissions).toMatchObject([{ costRecord: { id: reloaded.v.cost.record?.id } }]); expect(web.inStock()).toBe(1);
  });
  it("opens the row of a save that broke off, once its cost is discarded after a reload", async () => {
    const first = await web.open(); await web.row(first, "Red", "6", "INV-7"); await web.price(first, "12");
    web.server.before = (path, body) => path === "/cost-draft" && body?.action === "prepare" ? unavailable() : undefined; await web.save(first); web.server.before = null; await web.closeAll();
    const again = await web.open(); expect(again.v.delivery.draft?.rows).toMatchObject([{ status: "prepared", costRecordId: again.v.cost.record?.id }]); expect(again.v.notice).toContain("tick that it is right");
    await act(async () => { await again.v.cost.abandon(); });
    expect(again.v.delivery.draft?.rows).toMatchObject([{ status: "review" }]); expect(again.v.recoveryBlocked).toBe(false);
  });
  it("opens the row also when the reference to its discarded cost is gone", async () => {
    const first = await web.open(); await web.row(first, "Red", "6", "INV-7"); await web.price(first, "12"); web.server.before = (path) => path === "" ? unavailable() : undefined;
    await web.save(first); web.server.before = null; await web.closeAll();
    const record = web.server.open()!; web.server.write({ action: "abandon", id: record.id, expectedRevision: record.revision });
    localStorage.removeItem(Object.keys(localStorage).find((name) => name.includes("private-record"))!);
    const again = await web.open(); expect(again.v.delivery.draft?.rows).toMatchObject([{ status: "review" }]); expect(again.v.cost.draft).toBeNull();
  });
  it.each([true, false])("opens the row when a failed tie is tried again, also when the price is ticked: %s", async (ticked) => {
    const first = await web.open(); await web.row(first, "Red", "6", "INV-7"); await web.price(first, "12");
    web.server.before = (path, body) => path === "/cost-draft" && body?.action === "prepare" ? unavailable() : undefined; await web.save(first); web.server.before = null;
    expect(first.v.delivery.draft?.rows).toMatchObject([{ status: "prepared" }]); if (!ticked) await act(async () => first.v.cost.setConfirmed(false));
    await act(async () => { await first.v.cost.retryRetention(); });
    expect(first.v.delivery.draft?.rows).toMatchObject([{ status: "review" }]); expect(first.v.recoveryBlocked).toBe(false);
  });
  it("keeps the reference to another receipt's cost when an old window learns that its own is gone", async () => {
    const old = await web.open(); await web.row(old, "Red", "6", "INV-7"); await web.price(old, "12");
    web.server.before = (path) => path === "/cost-draft" ? unavailable() : undefined; await act(async () => { old.v.cost.setAmount("13"); old.v.cost.setConfirmed(true); }); await web.wait(); web.server.before = null;
    const next = await web.open(); await act(async () => { await next.v.cost.abandon(); }); await web.price(next, "14"); web.losing(); await web.save(next); web.online();
    const kept = readCostPointer(testPartition); expect(kept).toMatchObject({ id: web.server.open()?.id ?? next.v.cost.record?.id });
    await act(async () => { await old.v.cost.retryRetention(); }); expect(readCostPointer(testPartition)).toEqual(kept);
  });
  it.each(["refused", "discarded"])("opens a receipt that came back without a row again when it is %s", async (how) => {
    const first = await web.open(); await web.row(first, "Red", "6", "INV-7"); await web.price(first, "12"); web.server.before = (path) => path === "" ? unavailable() : undefined; await web.save(first); web.server.before = null; await web.closeAll(); localStorage.clear();
    const other = await web.open(); expect(other.v.delivery.draft?.rows).toMatchObject([{ status: "legacy_pending" }]);
    if (how === "refused") { web.server.before = (path) => path === "" ? approvalGone() : undefined; await web.save(other); web.server.before = null; } else await act(async () => { await other.v.cost.abandon(); });
    expect(other.v.delivery.draft?.rows).toMatchObject([{ status: "review", legacyReview: { packageCount: "6" } }]);
    await act(async () => { other.v.delivery.clear(); }); expect(other.v.delivery.draft?.rows).toEqual([]);
  });
});
