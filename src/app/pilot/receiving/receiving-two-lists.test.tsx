import { act } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { approvalGone, testId, testScope, unavailable } from "./receiving-server.test-helper";
import { receivingTabs, submitEvent, type Tab } from "./receiving-tabs.test-helper";

let web: ReturnType<typeof receivingTabs>;
beforeEach(() => { web = receivingTabs(); web.start(); });
afterEach(async () => web.stop());

const answer = async (tab: Tab, keep: "saved" | "mine") => { await act(async () => tab.v.resolveList(keep)); await web.wait(); };
const rows = (tab: Tab) => tab.v.delivery.draft?.rows;
async function twoTabs() { const setup = await web.open(); await web.row(setup, "Red", "6", "INV-7"); await web.closeAll(); return [await web.open(), await web.open()] as const; }

describe("one delivery list changed in two tabs", () => {
  it("goes on after the choice when a row with none accepted was held up", async () => {
    const setup = await web.open(); await web.row(setup, "Red", "6", "INV-7"); await act(async () => setup.v.setPackageCount("0"));
    await act(async () => { setup.v.delivery.edit({ excluded: "6", disposition: "excluded", note: "corked" }); }); await act(async () => { setup.v.delivery.confirm(); }); await web.closeAll();
    const other = await web.open(), here = await web.open(); await act(async () => other.v.setSourceRef("INV-9")); await web.save(here);
    expect(here.v.delivery.other).toBeTruthy(); await answer(here, "mine");
    expect(here.v.recoveryBlocked).toBe(false); expect(rows(here)).toMatchObject([{ status: "zero" }]); expect(here.v.attempt).toBeNull();
  });
  it.each(["mine", "saved"] as const)("sends a receipt again after the choice of %s, when its answer came while the list changed", async (keep) => {
    const [, here] = await twoTabs(), key = Object.keys(localStorage).find((name) => name.includes(":delivery:"))!;
    web.server.before = (path) => { if (path === "") { web.server.before = null; localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), activeRowId: null })); } return undefined; };
    await web.save(here); expect(here.v.notice).toContain("couldn’t mark its row"); expect(here.v.delivery.other).toBeTruthy();
    await answer(here, keep); expect(here.v.recoveryBlocked).toBe(false);
    await web.save(here); expect(here.v.recorded).not.toBeNull(); expect(here.v.pending).toBeNull(); expect(rows(here)).toMatchObject([{ status: "recorded" }]);
    expect(web.inStock()).toBe(1);
  });
  it("goes on after the choice when the list save was held up", async () => {
    const [other, here] = await twoTabs();
    await act(async () => { other.v.delivery.edit({ note: "seen" }); }); await act(async () => { await here.v.saveList(rows(here)!.map((row) => row.id)); });
    expect(here.v.delivery.other).toBeTruthy(); expect(web.server.submissions).toEqual([]); await answer(here, "saved");
    expect(here.v.recoveryBlocked).toBe(false); expect(rows(here)).toMatchObject([{ status: "review", note: "seen" }]);
  });
  it.each(["Red", "Anything"])("never brings back an entry whose list the other tab cleared during the search for %s", async (words) => {
    const [, here] = await twoTabs(); await act(async () => here.v.setQuery(words)); const other = await web.open();
    let go = () => {}, done: Promise<unknown> = Promise.resolve(); const hold = new Promise<void>((free) => { go = free; });
    web.server.before = async (path) => { if (path === "/lookup") await hold; return undefined; };
    await act(async () => { done = here.v.search(submitEvent); await new Promise((free) => setTimeout(free, 5)); });
    await act(async () => { other.v.delivery.clear(); }); await act(async () => other.v.clearedList()); await act(async () => { go(); await done; });
    await web.closeAll(); const again = await web.open(); expect(rows(again)).toEqual([]); expect(again.v.attempt).toBeNull(); expect(again.v.query).toBe("");
  });
  it("shows a list that another tab changed instead of clearing it", async () => {
    const [other, here] = await twoTabs(); await act(async () => other.v.setPackageCount("8"));
    await act(async () => { expect(here.v.delivery.clear()).toBe(false); });
    expect(rows(here)).toMatchObject([{ accepted: "8" }]); expect(here.v.packageCount).toBe("8"); expect(here.v.delivery.other).toBeFalsy(); expect(here.v.recoveryBlocked).toBe(false); expect(here.v.notice).toContain("wasn’t cleared");
    await act(async () => { expect(here.v.delivery.clear()).toBe(true); }); expect(rows(here)).toEqual([]);
  });
  it("says which receipt to finish first when both lists wait for an answer", async () => {
    const setup = await web.open(); await web.row(setup, "Red", "6", "INV-7"); await web.closeAll();
    const here = await web.open(); web.losing(); await web.save(here); web.online();
    const key = Object.keys(localStorage).find((name) => name.includes(":delivery:"))!, list = JSON.parse(localStorage.getItem(key)!);
    const other = "10000000-0000-4000-8000-000000000999"; list.rows[0] = { ...list.rows[0], id: other, operationKey: other, product: "White", submission: { ...list.rows[0].submission, operationKey: other } }; list.activeRowId = other;
    localStorage.setItem(key, JSON.stringify(list)); await act(async () => { here.v.delivery.retryRetention(); }); expect(here.v.delivery.other).toBeTruthy();
    await answer(here, "saved"); expect(here.v.notice).toContain("row 1, White"); expect(here.v.delivery.other).toBeTruthy();
  });
});

it("can discard the cost again after a refused receipt's first discard failed", async () => {
  const tab = await web.open(); await web.row(tab, "Red", "6", "INV-7"); await web.price(tab, "12");
  web.server.before = (path, body) => path === "" ? approvalGone() : body?.action === "abandon" ? unavailable() : undefined; await web.save(tab); web.server.before = null;
  expect(tab.v.notice).toContain("discard it below"); expect(tab.v.cost.blocked).toBe(true);
  await act(async () => { expect(await tab.v.cost.abandon()).toBe(true); });
  expect(tab.v.cost.draft).toBeNull(); expect(rows(tab)).toMatchObject([{ status: "review" }]); expect(tab.v.recoveryBlocked).toBe(false);
});

it("looks up a wine kept from an earlier visit before its first send, and never before a resend", async () => {
  const first = await web.open(); await web.row(first, "Red", "6", "INV-7"); await web.closeAll();
  const twice = (path: string) => path === "/lookup" ? new Response(JSON.stringify({ scope: testScope, result: { kind: "ambiguous", confirmable: false, reason: "duplicate_identity", candidates: [web.server.wines.red, { ...web.server.wines.red, approvalId: testId(190) }] } }), { headers: { "Content-Type": "application/json" } }) : undefined;
  const tab = await web.open(); web.server.before = twice; await web.save(tab); expect(web.server.submissions).toEqual([]); expect(tab.v.notice).toContain("more than once"); expect(tab.v.busy).toBe(false);
  web.server.before = null; web.losing(); await web.save(tab); expect(web.inStock()).toBe(1); await web.closeAll(); web.online(); web.server.before = twice;
  const later = await web.open(); await web.save(later); expect(later.v.recorded).not.toBeNull(); expect(web.inStock()).toBe(1);
});
