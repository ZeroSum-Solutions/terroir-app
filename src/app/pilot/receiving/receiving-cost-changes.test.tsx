import { act, useLayoutEffect, type FormEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./receive-access-api", async (original) => ({ ...await original<typeof import("./receive-access-api")>(), loadReceiveAccess: async () => ({ canReceive: true, canCorrect: true }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/receiving", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn() }) }));
import { approvalGone, receivingServer, testId, testPartition, testScope, unavailable, type CostWrite } from "./receiving-server.test-helper";
import { ReceivingClient } from "./receiving-client";
import { CostRetentionRetry } from "./receiving-cost-review";
import { useReceiving } from "./use-receiving";

const event = { preventDefault() {} } as FormEvent<HTMLFormElement>;
let server: ReturnType<typeof receivingServer>, value: ReturnType<typeof useReceiving>, root: Root | null, host: HTMLDivElement;
function Harness() { const receiving = useReceiving(testScope); useLayoutEffect(() => { value = receiving; }); return <output>{receiving.notice}</output>; }
const wait = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
async function mount(full = false) {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(full ? <ReceivingClient initialScope={testScope} /> : <Harness />)); await wait();
}
async function unmount() { await act(async () => root?.unmount()); root = null; host?.remove(); }
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === label);
const press = (label: string) => act(async () => button(label)!.click());
const lastWrite = () => server.writes.at(-1)!;
/** Six bottles of red, checked, with a cost form open. Nothing about the cost has been sent. */
async function sixReds(count = "6") {
  await act(async () => value.setQuery("Red")); await act(async () => value.search(event));
  await act(async () => value.setPackageCount(count)); await act(async () => value.setSourceRef("INV-7"));
  await act(async () => value.delivery.edit({ planned: count, arrived: count, excluded: "0" })); await act(async () => value.delivery.confirm());
  await act(async () => value.cost.enable());
}
const price = (amount: string) => act(async () => { value.cost.setAmount(amount); value.cost.setConfirmed(true); });
/** The other window saves over the open cost. */
function otherWindow(amount: string) {
  const open = server.open()!; return server.write({ action: "save", id: open.id, expectedRevision: open.revision, draft: { ...open.draft, costAmount: amount } });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); sessionStorage.clear(); server = receivingServer();
  let key = 30; vi.stubGlobal("crypto", { randomUUID: () => testId(key++) }); vi.stubGlobal("fetch", vi.fn(server.fetch));
});
afterEach(async () => { await unmount(); document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("a cost and the receipt it belongs to", () => {
  it("sends the count on the screen when it changed while the first price was being saved", async () => {
    await mount(); await sixReds();
    let release = () => {}; const held = new Promise<void>((done) => { release = done; });
    server.before = async (path, body) => { if (path === "/cost-draft" && body?.action === "save") { server.before = null; await held; } return undefined; };
    await price("12.00"); await act(async () => value.setPackageCount("8")); await act(async () => { release(); }); await wait();
    expect(value.cost.draft).toMatchObject({ packageCount: "8", costConfirmed: false });
    await act(async () => value.delivery.edit({ planned: "8", arrived: "8" })); await act(async () => value.delivery.confirm());

    await act(async () => value.confirm(event));
    expect(server.submissions).toHaveLength(0); expect(value.delivery.row?.status).toBe("review");
    expect(value.notice).toContain("Check the cost again");

    await act(async () => value.cost.setConfirmed(true)); await act(async () => value.confirm(event));
    expect(server.submissions).toHaveLength(1); expect(server.submissions[0]).toMatchObject({ packageCount: 8, cost: { costMinor: "1200" } });
    expect(value.recorded).not.toBeNull();
  });

  it("sends nothing about a cost until its price is ticked", async () => {
    await mount(); await sixReds();
    for (const amount of ["1", "12", "125"]) await act(async () => value.cost.setAmount(amount));
    expect(server.writes).toEqual([]); expect(value.cost.unsaved).toBe(true); expect(value.cost.canLeave()).toBe(false);
    await act(async () => value.cost.setConfirmed(true));
    expect(server.writes).toHaveLength(1); expect(server.open()?.draft).toMatchObject({ costAmount: "125", costConfirmed: true });
  });
});

describe("a cost another window changed", () => {
  it.each([["theirs", "15.00", "1500"], ["mine", "13.00", "1300"]] as const)("asks which price is right and saves %s only after it was ticked again", async (keep, amount, minor) => {
    await mount(); await sixReds(); await price("12.00"); otherWindow("15.00");
    await price("13.00"); expect(value.cost.blocked).toBe(true);
    await act(async () => value.cost.retryRetention());
    expect(server.open()?.draft.costAmount).toBe("15.00"); expect(value.cost.conflict?.draft.costAmount).toBe("15.00"); expect(value.cost.draft?.costAmount).toBe("13.00");
    const asked = server.writes.length;
    await act(async () => value.cost.resolveConflict(keep));
    expect(server.writes).toHaveLength(asked); expect(value.cost.draft).toMatchObject({ costAmount: amount, costConfirmed: false });
    await act(async () => value.confirm(event)); expect(server.submissions).toHaveLength(0);
    await act(async () => value.cost.setConfirmed(true)); await act(async () => value.confirm(event));
    expect(server.submissions[0]).toMatchObject({ cost: { costMinor: minor } });
  });

  it("asks also when the other window holds the open cost under its own number", async () => {
    await mount(); await sixReds();
    const draft = { ...value.cost.draft!, costAmount: "20.00", costConfirmed: true };
    server.write({ action: "save", id: testId(800), expectedRevision: 0, draft });
    await price("12.00"); expect(value.cost.blocked).toBe(true); await act(async () => value.cost.retryRetention());
    expect(value.cost.conflict?.id).toBe(testId(800)); expect(server.open()?.draft.costAmount).toBe("20.00");
    await act(async () => value.cost.resolveConflict("mine")); await act(async () => value.cost.setConfirmed(true));
    expect(server.open()).toMatchObject({ id: testId(800), draft: { costAmount: "12.00" } }); await act(async () => value.confirm(event));
    expect(server.submissions).toHaveLength(1);
  });

  it("keeps its own price without asking when only the answer was lost", async () => {
    await mount(); await sixReds();
    server.before = (path, body) => { if (path === "/cost-draft" && body?.action === "save") { server.before = null; server.write(body as CostWrite); return unavailable(); } return undefined; };
    await price("12.00"); expect(value.cost.blocked).toBe(true);
    await act(async () => { expect(await value.cost.retryRetention()).toBe(true); });
    expect(value.cost.conflict).toBeNull(); expect(value.cost.blocked).toBe(false); expect(server.open()?.draft.costAmount).toBe("12.00");
  });

  it("keeps a new price typed here when another window discarded the cost, and offers no second try", async () => {
    await mount(); await sixReds(); await price("12.00");
    const kept = server.open()!; server.write({ action: "abandon", id: kept.id, expectedRevision: kept.revision });
    await price("13.00"); expect(value.cost.blocked).toBe(true); expect(renderToStaticMarkup(<CostRetentionRetry cost={value.cost} />)).toContain("Try keeping the cost again");
    await act(async () => { expect(await value.cost.retryRetention()).toBe(true); });
    expect(server.open()).toBeFalsy(); expect(value.cost.draft).toMatchObject({ costAmount: "13.00", costConfirmed: false });
    expect(renderToStaticMarkup(<CostRetentionRetry cost={value.cost} />)).toBe("");
    await act(async () => value.cost.setConfirmed(true));
    expect(server.open()?.draft.costAmount).toBe("13.00"); expect(server.open()?.id).not.toBe(kept.id);
  });
});

describe("a refused receipt with a cost", () => {
  it("opens the row again, drops the cost and lets another wine be saved", async () => {
    await mount(); await sixReds(); await price("12.00");
    server.before = (path) => path === "" ? approvalGone() : undefined;
    await act(async () => value.confirm(event));
    expect(value.notice).toContain("no longer approved"); expect(value.notice).toContain("Nothing was added to stock"); expect(value.notice).toContain("cost was discarded");
    expect(server.open()).toBeNull(); expect(value.pending).toBeNull(); expect(value.recoveryBlocked).toBe(false);
    expect(value.delivery.row).toMatchObject({ status: "review", candidate: null, accepted: "6", sourceRef: "INV-7" });
    server.before = null; await act(async () => value.setQuery("White")); await act(async () => value.search(event));
    await act(async () => value.delivery.confirm()); await act(async () => value.confirm(event));
    expect(value.recorded).not.toBeNull(); expect(server.submissions[1].operationKey).not.toBe(server.submissions[0].operationKey);
    expect(server.submissions[1]).toMatchObject({ packageId: server.wines.white.packageId, packageCount: 6 });
  });

  it("keeps the exact receipt when its answer never came", async () => {
    await mount(); await sixReds(); await price("12.00"); server.before = (path) => path === "" ? unavailable() : undefined;
    await act(async () => value.confirm(event)); expect(value.delivery.draft?.rows[0].status).toBe("prepared"); expect(server.open()?.state).toBe("prepared");
    server.before = null; await act(async () => value.confirm(event));
    expect(server.submissions[1]).toEqual(server.submissions[0]); expect(value.recorded).not.toBeNull();
  });
});

describe("leaving or getting back a cost on the screen", () => {
  it("offers to discard a cost that was never sent, and then the list is free again", async () => {
    await mount(); await sixReds(); await price("12.00"); await unmount();
    await mount(true); expect(button("Discard this cost")?.disabled).toBe(false);
    await press("Discard this cost"); expect(lastWrite().action).toBe("abandon"); expect(server.open()).toBeNull();
    expect(button("Discard this cost")).toBeUndefined(); expect(button("Add optional cost per package")).toBeDefined();
  });

  it("offers the discard also when no wine is chosen", async () => {
    await mount(true); await unmount(); await mount(); await sixReds(); await price("12.00"); await act(async () => value.setQuery("Something else")); await unmount();
    await mount(true); expect(host.textContent).toContain("A cost is open here: USD 12.00 per package");
    await press("Discard this cost"); expect(server.open()).toBeNull(); expect(host.textContent).not.toContain("A cost is open here");
  });

  it.each([true, false])("can do what it asks after a save broke off, also after a reload: %s", async (reload) => {
    await mount(); await sixReds(); await price("12.00"); await unmount(); await mount(true);
    const tick = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!, amount = () => host.querySelector<HTMLInputElement>("#receiving-cost-amount")!;
    await act(async () => tick().click()); await wait(); server.before = (path, body) => path === "/cost-draft" && body?.action === "prepare" ? unavailable() : undefined;
    await press("Save to stock"); await wait(); server.before = null; expect(server.submissions).toHaveLength(0);
    if (reload) { await unmount(); await mount(true); expect(host.querySelector("[data-pilot-receiving-notice]")?.textContent).toContain("tick that it is right"); }
    else { await press("Try keeping the cost again"); await wait(); }
    expect(amount().matches(":disabled")).toBe(false); expect(tick().matches(":disabled")).toBe(false); expect(host.querySelector<HTMLInputElement>("#receiving-count")!.disabled).toBe(true);
    if (!tick().checked) { await act(async () => tick().click()); await wait(); }
    await press("Send the saved receipt again"); await wait();
    expect(server.submissions).toMatchObject([{ packageCount: 6, cost: { costMinor: "1200" } }]); expect(host.querySelector("[data-pilot-receiving-recorded]")).not.toBeNull();
  });

  it("gives a cost that comes back on another browser an unchecked row, and saves it from there", async () => {
    await mount(); await sixReds(); await price("10.00"); await unmount(); localStorage.clear();
    await mount();
    expect(value.delivery.row).toMatchObject({ status: "review", accepted: "6", sourceRef: "INV-7", confirmedRevision: null, planned: "", arrived: "" });
    expect(value.attempt?.candidate.wineName).toBe("Red"); expect(value.cost.draft?.costAmount).toBe("10.00");
    await act(async () => value.confirm(event)); expect(server.submissions).toHaveLength(0);
    await act(async () => value.delivery.edit({ planned: "6", arrived: "6", excluded: "0" })); await act(async () => value.delivery.confirm());
    if (!value.cost.draft?.costConfirmed) await act(async () => value.cost.setConfirmed(true));
    await act(async () => value.confirm(event)); expect(server.submissions[0]).toMatchObject({ packageCount: 6, cost: { costMinor: "1000" } });
  });

  it("frees the page once a second look finds no cost waiting", async () => {
    server.before = (path) => path === "/cost-permission" ? unavailable() : undefined;
    await mount(); expect(value.cost.blocked).toBe(true); expect(value.recoveryBlocked).toBe(true);
    server.before = null; await act(async () => value.retryCheckingAccess()); await wait();
    expect(value.cost.blocked).toBe(false); expect(value.recoveryBlocked).toBe(false); expect(value.notice).toBeFalsy();
    await sixReds(); await act(async () => value.cost.setAmount("")); await act(async () => value.cost.abandon());
    await act(async () => value.confirm(event)); expect(server.submissions[0]).toMatchObject({ packageCount: 6, expectedActorUserId: testPartition.actorUserId });
  });
});
