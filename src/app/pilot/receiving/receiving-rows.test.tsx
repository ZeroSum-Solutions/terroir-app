import { act, useLayoutEffect, type FormEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./receive-access-api", async (original) => ({ ...await original<typeof import("./receive-access-api")>(), loadReceiveAccess: async () => ({ canReceive: true, canCorrect: true }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/receiving", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn() }) }));
import { confirmDeliveryRow, editDeliveryRow, newDeliveryRow, prepareDeliveryRow, recordDeliveryRow, type DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { readDeliveryDraftSnapshot, saveDeliveryDraftAgainst } from "@/domains/pilot/receiving/delivery-storage";
import { readReceivingDraft } from "@/domains/pilot/receiving/review-draft";
import { approvalGone, receivingServer, testId, testPartition, testScope, unavailable } from "./receiving-server.test-helper";
import { ReceivingClient } from "./receiving-client";
import { useReceiving } from "./use-receiving";

const event = { preventDefault() {} } as FormEvent<HTMLFormElement>;
let server: ReturnType<typeof receivingServer>, value: ReturnType<typeof useReceiving>, root: Root | null, host: HTMLDivElement;
function Harness() { const receiving = useReceiving(testScope); useLayoutEffect(() => { value = receiving; }); return null; }
const wait = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
async function mount(full = false) {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(full ? <ReceivingClient initialScope={testScope} /> : <Harness />)); await wait();
}
async function unmount() { await act(async () => root?.unmount()); root = null; host?.remove(); }
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === label);
const press = async (label: string) => { await act(async () => button(label)!.click()); await wait(); };
const search = async (text: string) => { await act(async () => value.setQuery(text)); await act(async () => value.search(event)); };
const checked = async (count: string) => { await act(async () => value.delivery.edit({ planned: count, arrived: count, excluded: "0" })); await act(async () => value.delivery.confirm()); };
const stored = () => readDeliveryDraftSnapshot(testPartition, () => testId(700));
/** What another tab does: it changes the list this browser keeps. */
const otherTab = (change: (row: DeliveryRow) => DeliveryRow) => { const list = stored(); expect(saveDeliveryDraftAgainst(list, { ...list.value, rows: list.value.rows.map(change) })).not.toBeNull(); };
const PASTED = "product,package_count,source_ref\nRed,6,INV-7\nWhite,12,INV-8";
async function sixReds() { await search("Red"); await act(async () => value.setPackageCount("6")); await act(async () => value.setSourceRef("INV-7")); await checked("6"); }

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); sessionStorage.clear(); server = receivingServer(); server.costAllowed = false;
  let key = 30; vi.stubGlobal("crypto", { randomUUID: () => testId(key++) }); vi.stubGlobal("fetch", vi.fn(server.fetch));
});
afterEach(async () => { await unmount(); document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("a receipt the ledger refuses", () => {
  it("opens its row again when the wine's approval is gone, also after a reload", async () => {
    await mount(); await sixReds(); server.before = (path) => path === "" ? approvalGone() : undefined;
    await act(async () => value.confirm(event));
    expect(value.notice).toContain("Nothing was added to stock"); expect(value.pending).toBeNull(); expect(value.recoveryBlocked).toBe(false);
    expect(value.delivery.row).toMatchObject({ status: "review", candidate: null, accepted: "6", sourceRef: "INV-7" });
    await unmount(); server.before = null; await mount(); expect(value.pending).toBeNull(); expect(value.delivery.row?.status).toBe("review");
    await search("White"); await act(async () => value.delivery.confirm()); await act(async () => value.confirm(event));
    expect(value.recorded).not.toBeNull(); expect(server.submissions[1]).toMatchObject({ packageId: server.wines.white.packageId, packageCount: 6 });
    expect(server.submissions[1].operationKey).not.toBe(server.submissions[0].operationKey);
  });

  it("keeps an unanswered receipt exactly as it was, also when its details are refused on the next try", async () => {
    await mount(); await sixReds(); server.before = (path) => path === "" ? unavailable() : undefined; await act(async () => value.confirm(event));
    expect(value.pending).not.toBeNull();
    server.before = (path) => path === "" ? new Response(JSON.stringify({ message: "Check the details." }), { status: 400 }) : undefined; await act(async () => value.confirm(event));
    expect(value.pending).not.toBeNull(); expect(value.delivery.draft?.rows[0].status).toBe("prepared"); expect(server.submissions[1]).toEqual(server.submissions[0]);
  });
});

describe("one row at a time", () => {
  it("doesn't bring a cleared list's last wine back", async () => {
    await mount(true); await unmount(); await mount(); await act(async () => value.delivery.importText(PASTED));
    await act(async () => value.delivery.select(value.delivery.draft!.rows[0].id)); await search("Red"); await unmount();
    await mount(true); await press("Paste a delivery list"); await press("Clear this list");
    expect(host.querySelector<HTMLInputElement>("#receiving-query")!.value).toBe(""); expect(host.querySelector("[data-pilot-receiving-notice]")).toBeNull();
    expect(readReceivingDraft(testPartition)).toMatchObject({ query: "", packageCount: "1", sourceRef: "", attempt: null });
    await unmount(); await mount(); expect(value.delivery.draft?.rows).toEqual([]); expect(value.attempt).toBeNull();
  });

  it("takes the saved receipt's card away when another row opens, and its button leaves that row alone", async () => {
    await mount(); await act(async () => value.delivery.importText(PASTED)); const [red, white] = value.delivery.draft!.rows;
    await act(async () => value.delivery.select(red.id)); await search("Red"); await act(async () => value.setPackageCount("6")); await checked("6"); await act(async () => value.confirm(event));
    expect(value.recorded).not.toBeNull();
    await act(async () => value.delivery.select(white.id)); expect(value.recorded).toBeNull();
    await search("White"); await act(async () => value.setPackageCount("12")); const before = value.delivery.row;
    await act(async () => value.receiveAnother());
    expect(value.delivery.row).toEqual(before); expect(value.attempt?.candidate.wineName).toBe("White"); expect(value.packageCount).toBe("12"); expect(value.sourceRef).toBe("INV-8");
  });

  it("drops the wines found for one row when another row opens", async () => {
    await mount(); await act(async () => value.delivery.importText(PASTED)); const [first, second] = value.delivery.draft!.rows;
    await act(async () => value.delivery.select(second.id)); await search("White");
    await act(async () => value.delivery.select(first.id)); await search("Producer"); expect(value.lookup?.kind).toBe("ambiguous"); const { red } = server.wines;
    await act(async () => value.delivery.select(second.id)); expect(value.lookup).toBeNull();
    await act(async () => value.chooseCandidate(red)); expect(value.delivery.row?.candidate?.wineName).toBe("White");
  });

  it("doesn't open another row while a search is still running", async () => {
    await mount(); await act(async () => value.delivery.importText(PASTED)); const [first, second] = value.delivery.draft!.rows;
    await act(async () => value.delivery.select(first.id)); let release = () => {}; const held = new Promise<void>((done) => { release = done; });
    server.before = async (path) => { if (path === "/lookup") await held; return undefined; };
    let searching!: Promise<void>; await act(async () => { searching = value.search(event); await Promise.resolve(); });
    await act(async () => { expect(value.delivery.select(second.id)).toBe(false); }); await act(async () => { release(); await searching; });
    expect(value.delivery.row).toMatchObject({ id: first.id, candidate: { wineName: "Red" } });
  });
});

describe("a delivery with 100 finished wines", () => {
  function fill() {
    const list = stored(), { red } = server.wines;
    const rows = Array.from({ length: 100 }, (_, index) => {
      const key = testId(3000 + index), submission = { operationKey: key, approvalId: red.approvalId, packageId: red.packageId, packageCount: 1, packageVolumeMl: 750, sourceRef: "INV-1", expectedActorUserId: testScope.actorUserId };
      const row = confirmDeliveryRow(editDeliveryRow(newDeliveryRow(key, index + 1, "Red", "INV-1"), { candidate: red, operationKey: key, planned: "1", arrived: "1", accepted: "1", excluded: "0" }));
      return recordDeliveryRow(prepareDeliveryRow(row, submission), submission, { operationKey: key, receiptId: testId(5000 + index), committedAt: "2026-10-14T00:00:00Z" });
    });
    // A list grows row by row, so the full one is put in place at once instead.
    localStorage.setItem(`terroir:receiving:delivery:v1:${testPartition.actorUserId}:${testPartition.businessId}:${testPartition.venueId}`, JSON.stringify({ ...list.value, rows }));
  }
  it("says so instead of blaming the browser, and starts a new delivery for the next wine", async () => {
    fill(); await mount(); await search("White");
    expect(value.notice).toContain("already has 100 wines"); expect(value.recoveryBlocked).toBe(false); expect(value.delivery.draft?.rows).toHaveLength(100);
    await unmount(); await mount(true); expect(host.textContent).toContain("every one is finished"); await press("Start a new delivery"); await unmount();
    await mount(); expect(value.delivery.draft?.rows).toEqual([]);
    await search("White"); expect(value.delivery.row?.candidate?.wineName).toBe("White");
  });
});

describe("a list another tab changed", () => {
  it.each([["saved", "8"], ["mine", "7"]] as const)("shows both versions and goes on with the one the person keeps: %s", async (keep, count) => {
    await mount(); await sixReds(); otherTab((row) => editDeliveryRow(row, { accepted: "8" }));
    await act(async () => value.setPackageCount("7"));
    expect(value.delivery.other?.value.rows[0].accepted).toBe("8"); expect(value.delivery.draft?.rows[0].accepted).toBe("7"); expect(stored().value.rows[0].accepted).toBe("8");
    await act(async () => value.resolveList(keep));
    expect(value.delivery.blocked).toBe(false); expect(value.recoveryBlocked).toBe(false); expect(value.packageCount).toBe(count); expect(stored().value.rows[0].accepted).toBe(count);
    expect(server.submissions).toHaveLength(0);
    await checked(count); await act(async () => value.confirm(event)); expect(server.submissions[0]).toMatchObject({ packageCount: Number(count) });
  });

  it("says both numbers on the screen and offers the choice", async () => {
    await mount(); await sixReds(); await unmount(); await mount(true); otherTab((row) => editDeliveryRow(row, { accepted: "8" }));
    const count = host.querySelector<HTMLInputElement>("#receiving-count")!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(count, "7"); count.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(host.textContent).toContain("This delivery list changed in another tab"); expect(host.textContent).toContain("accepted 8"); expect(host.textContent).toContain("accepted 7");
    await press("Use the saved list"); expect(host.querySelector<HTMLInputElement>("#receiving-count")!.value).toBe("8"); expect(host.textContent).not.toContain("changed in another tab");
  });

  it("never lets an older list replace one that holds saved receipts", async () => {
    await mount(); await sixReds();
    otherTab((row) => { const submission = { operationKey: row.operationKey!, approvalId: row.candidate!.approvalId, packageId: row.candidate!.packageId, packageCount: 6, packageVolumeMl: 750, sourceRef: "INV-7", expectedActorUserId: testScope.actorUserId }; return prepareDeliveryRow(row, submission); });
    await act(async () => value.setPackageCount("7")); await act(async () => value.resolveList("mine"));
    expect(stored().value.rows[0]).toMatchObject({ status: "prepared", accepted: "6" }); expect(value.delivery.other).not.toBeNull();
    await act(async () => value.resolveList("saved")); expect(value.delivery.draft?.rows[0]).toMatchObject({ status: "prepared", accepted: "6" });
  });
});

describe("past receipts on the same screen", () => {
  it("are read again after a receipt was saved", async () => {
    await mount(); await sixReds(); await unmount(); await mount(true); await press("Past receipts and corrections");
    const reads = () => vi.mocked(fetch).mock.calls.filter((call) => String(call[0]).includes("/receiving/history")).length, before = reads(); expect(before).toBeGreaterThan(0);
    await act(async () => host.querySelector<HTMLButtonElement>("[data-pilot-receiving-confirm]")!.click()); await wait();
    expect(server.submissions).toHaveLength(1); expect(reads()).toBeGreaterThan(before);
  });
  it("are counted as changed for every receipt a list saves", async () => {
    await mount(); await act(async () => value.delivery.importText(PASTED));
    for (const [index, name] of ["Red", "White"].entries()) { const row = value.delivery.draft!.rows[index]; await act(async () => value.delivery.select(row.id)); await search(name); await act(async () => value.setPackageCount("2")); await checked("2"); }
    server.before = (path) => path === "" && server.submissions.length === 2 ? unavailable() : undefined;
    await act(async () => value.saveList(value.delivery.draft!.rows.map((row) => row.id)));
    expect(server.submissions).toHaveLength(2); expect(value.stockChanges).toBe(1);
  });
});
