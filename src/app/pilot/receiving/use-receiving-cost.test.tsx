import { act, useEffect, type FormEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceNavigation } from "../workspace-navigation";
import { useReceiving } from "./use-receiving";
import { ReceivingClient } from "./receiving-client";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { ReceivingCostReview } from "./receiving-cost-review";
import { privateCostRecordSchema, type PrivateCostRecord } from "@/domains/pilot/receiving/cost-contract";
import { receiptSubmissionSchema } from "@/domains/pilot/receiving/review-draft";
import { saveCostPointer } from "./cost-api";
const access = vi.hoisted(() => ({ read: async () => ({ canReceive: true, canCorrect: true }) }));
vi.mock("./receive-access-api", async (original) => ({ ...await original<typeof import("./receive-access-api")>(), loadReceiveAccess: () => access.read() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/receiving", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/app/(app)/theme-toggle", () => ({ ThemeToggle: () => null }));
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { actorUserId: id(1), businessId: id(2), venueId: id(3), businessName: "Business", venueName: "Venue", role: "owner" };
const candidate = { approvalId: id(4), packageId: id(5), producerName: "Producer", wineName: "Wine", vintageKind: "unknown" as const, vintageYear: null, packageKind: "bottle", volumeMl: 750, countryCode: null, canonicalIdentity: "wine" };
const event = { preventDefault() {} } as FormEvent<HTMLFormElement>;
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
let value: ReturnType<typeof useReceiving>;
let root: Root | null, host: HTMLDivElement;
let record: PrivateCostRecord | null, allowed: boolean, actor: string, loseAck: boolean;
let submissions: Record<string, unknown>[], writes: Record<string, unknown>[];
let deferCommit: null | { promise: Promise<Response>; resolve: (response: Response) => void };
function Harness() {
  const receiving = useReceiving({ businessId: scope.businessId, venueId: scope.venueId });
  useEffect(() => { value = receiving; });
  return <><ReceivingCostReview cost={receiving.cost} disabled={Boolean(receiving.pending || receiving.busy)} /><output>{receiving.context.kind}</output><output>{receiving.notice}</output></>;
}
async function mount(full = false) { host = document.createElement("div"); document.body.append(host); root = createRoot(host); await act(async () => root!.render(<><WorkspaceNavigation />{full ? <ReceivingClient initialScope={scope} /> : <Harness />}</>)); }
function identity() { return { actorUserId: actor, businessId: scope.businessId, venueId: scope.venueId }; }
async function fetcher(raw: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(String(raw), "http://localhost"), requestScope = identity();
  if (url.pathname.endsWith("/workspaces")) return response({ contexts: [] });
  if (url.pathname.endsWith("/catalog")) return response({ scope: { ...scope, actorUserId: actor } });
  if (url.pathname.endsWith("/cost-permission")) return response({ scope: requestScope, canEnterAndViewCost: allowed });
  if (url.pathname.endsWith("/cost-draft")) {
    if (!allowed) return response({ message: "Denied" }, 403);
    if (init?.method !== "POST") return response({ scope: requestScope, record: record?.scope.actorUserId === actor ? record : null });
    const body = JSON.parse(String(init.body)); writes.push(body);
    if (body.action === "save") {
      if (record && record.id === body.id && record.state !== "draft") return response({ message: "conflict" }, 409);
      record = privateCostRecordSchema.parse({ version: 1, id: body.id, revision: (record && record.id === body.id ? record.revision : 0) + 1, state: "draft", scope: requestScope, draft: body.draft, submission: null });
    } else if (body.action === "prepare") {
      record = privateCostRecordSchema.parse({ ...record, revision: record!.revision + 1, state: "prepared", submission: body.submission });
    }
    if (body.action === "abandon") record = privateCostRecordSchema.parse({ ...record, revision: record!.revision + 1, state: "abandoned", submission: null });
    return response({ scope: requestScope, record });
  }
  if (url.pathname.endsWith("/lookup")) return response({ scope: { ...scope, actorUserId: actor }, result: { kind: "exact", confirmable: true, candidate } });
  if (url.pathname === "/api/pilot/receiving") {
    const body = JSON.parse(String(init?.body)); submissions.push(body);
    if (!allowed) return response({ message: "Denied" }, 403);
    const wire = { ...body }; delete wire.costRecord;
    if (body.costRecord && (!record || JSON.stringify(record.submission) !== JSON.stringify(receiptSubmissionSchema.omit({ costRecord: true }).parse(wire)))) return response({ code: "stock_operation_conflict", message: "Conflict" }, 409);
    if (record) record = { ...record, state: "recorded" };
    const ack = response({ scope: { ...scope, actorUserId: actor }, status: "committed", canonicalSubmission: JSON.stringify(receiptSubmissionSchema.parse(body)), receipt: { operationKey: body.operationKey, receiptId: id(20), committedAt: "2026-10-14T00:00:00Z" }, balance: null });
    if (deferCommit) return deferCommit.promise;
    if (loseAck) { loseAck = false; throw new Error("lost acknowledgement"); }
    return ack;
  }
  return response({}, 503);
}
async function startCost() {
  await act(async () => value.setQuery("Wine")); await act(async () => value.search(event));
  await act(async () => value.setSourceRef("Invoice"));
  await act(async () => value.delivery.edit({ planned: "1", arrived: "1", excluded: "0" }));
  await act(async () => value.delivery.confirm());
  await act(async () => value.cost.enable());
  await act(async () => value.cost.setAmount("0.00")); await act(async () => value.cost.setConfirmed(true));
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); sessionStorage.clear(); record = null; allowed = true; actor = scope.actorUserId; loseAck = false; submissions = []; writes = []; deferCommit = null;
  access.read = async () => ({ canReceive: true, canCorrect: true });
  let key = 30; vi.stubGlobal("crypto", { randomUUID: () => id(key++) }); vi.stubGlobal("fetch", vi.fn(fetcher));
});
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.restoreAllMocks(); });
describe("C8 actual receiving hook private lifecycle", () => {
  it("keeps draft/request/ack zero and exact retry privately across lost ACK and reload", async () => {
    await mount(); await startCost(); expect(host.textContent).toContain("USD 0.00 per package");
    loseAck = true; await act(async () => value.confirm(event));
    expect(receiptSubmissionSchema.parse(value.pending?.submission).cost).toEqual({ costMinor: "0", currency: "USD", basis: "per_package" });
    expect(record?.state).toBe("recorded"); const original = submissions[0];
    const stored = Array.from({ length: localStorage.length }, (_, n) => localStorage.getItem(localStorage.key(n)!)).join("\n");
    expect(stored).not.toMatch(/costMinor|costAmount|costCurrency|costConfirmed|USD|0\.00/); expect(sessionStorage.length).toBe(0);
    await act(async () => root!.unmount()); root = null; await mount();
    expect(value.pending?.submission).toEqual(original); expect(value.cost.draft?.costAmount).toBe("0.00");
    await act(async () => value.confirm(event)); expect(submissions[1]).toEqual(original); expect(value.recorded?.receipt.receiptId).toBe(id(20)); expect(value.pending).toBeNull();
    expect(Array.from({ length: localStorage.length }, (_, n) => localStorage.key(n)).some(key => key?.includes("private-record"))).toBe(false);
  });
  it("never sends a delivery row from the list once it went out with a cost, and says where to send it", async () => {
    await mount(); await act(async () => value.delivery.importText("product,package_count,source_ref\nWine,1,INV-1\nWine,2,INV-1"));
    await act(async () => value.delivery.select(value.delivery.draft!.rows[0].id)); await act(async () => value.search(event));
    await act(async () => value.setPackageCount("1")); await act(async () => value.delivery.edit({ arrived: "1", excluded: "0" })); await act(async () => value.delivery.confirm());
    await act(async () => value.cost.enable()); await act(async () => value.cost.setAmount("5.00")); await act(async () => value.cost.setConfirmed(true));
    loseAck = true; await act(async () => value.confirm(event)); expect(submissions).toHaveLength(1);
    const waiting = value.delivery.draft!.rows[0]; expect(waiting.status).toBe("prepared");
    await act(async () => value.saveList([waiting.id])); expect(submissions).toHaveLength(1);
    await act(async () => root!.unmount()); root = null; host.remove(); await mount(true); await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim() === "Paste a delivery list")!.click());
    expect(host.textContent).toContain("Row 2 was sent with a cost. Send it again in the receipt form above");
    expect([...host.querySelectorAll("button")].some(button => button.textContent?.trim().startsWith("Send row"))).toBe(false); expect(submissions).toHaveLength(1);
  });
  it("hides and purges memory on fresh denied retry while keeping only an opaque server recovery reference", async () => {
    await mount(); await startCost(); loseAck = true; await act(async () => value.confirm(event));
    allowed = false; await act(async () => value.confirm(event));
    expect(value.cost.allowed).toBe(false); expect(value.cost.draft).toBeNull(); expect(value.cost.record).toBeNull(); expect(host.textContent).not.toContain("USD 0.00");
    // The first try did reach stock, so the message must not say otherwise.
    expect(value.notice).toContain("An earlier try may already be in stock"); expect(value.notice).not.toContain("nothing was saved");
    expect(submissions.length).toBe(1); expect(record?.state).toBe("recorded");
    expect(Array.from({ length: localStorage.length }, (_, n) => localStorage.getItem(localStorage.key(n)!)).join()).not.toMatch(/USD|costMinor|0\.00/);
  });
  it("ignores a late acknowledgement after account change and never restores another actor's private record", async () => {
    await mount(); await startCost(); let resolve: (response: Response) => void = () => {};
    deferCommit = { promise: new Promise<Response>(done => { resolve = done; }), resolve: result => resolve(result) };
    let pending: Promise<void>; await act(async () => { pending = value.confirm(event); await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { actor = id(99); window.dispatchEvent(new Event("terroir:session-changed")); });
    expect(value.cost.draft).toBeNull(); expect(host.textContent).not.toContain("USD 0.00");
    await act(async () => { deferCommit!.resolve(response({ scope, status: "committed", canonicalSubmission: JSON.stringify(submissions[0]), receipt: { operationKey: submissions[0].operationKey, receiptId: id(20), committedAt: "2026-10-14T00:00:00Z" }, balance: null })); await pending!; });
    expect(value.recorded).toBeNull(); expect(value.pending).toBeNull(); expect(record?.scope.actorUserId).toBe(scope.actorUserId);
  });
  it("never falls back to plaintext when private server retention fails", async () => {
    await mount(); await act(async () => value.setQuery("Wine")); await act(async () => value.search(event));
    const original = vi.mocked(fetch); original.mockImplementation(async (raw, init) => String(raw).includes("cost-draft") && init?.method === "POST" ? response({}, 503) : fetcher(raw, init));
    await act(async () => value.cost.enable()); expect(value.cost.blocked).toBe(true);
    await act(async () => value.confirm(event)); expect(submissions).toEqual([]);
    expect(Array.from({ length: localStorage.length }, (_, n) => localStorage.getItem(localStorage.key(n)!)).join()).not.toMatch(/costAmount|costCurrency|costMinor/);
  });
});

function deferredResponse() { let resolve: (response: Response) => void = () => {}; const promise = new Promise<Response>(done => { resolve = done; }); return { promise, resolve }; }
async function input(selector: string, text: string) { await act(async () => { const element = host.querySelector<HTMLInputElement>(selector)!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, text); element.dispatchEvent(new Event("input", { bubbles: true })); }); }
async function click(label: string) { await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim() === label)!.click()); }
async function fullCost() {
  await mount(true); await input("#receiving-query", "Wine"); await click("Find wine"); await input("#receiving-source", "Invoice");
  await input("#delivery-planned", "1"); await input("#delivery-arrived", "1"); await input("#delivery-excluded", "0"); await click("These numbers are right"); await click("Add optional cost per package");
}
describe("C8 reviewed private retention boundary", () => {
  it("guards full ReceivingClient, ActionIsland, navigation, unload and reload until the latest failed queued value is retained", async () => {
    access.read = async () => { throw new Error("access read failed"); };
    await fullCost(); await click("Paste a delivery list");
    const gate = deferredResponse(); let delayed: { raw: string | URL | Request; init?: RequestInit } | null = null; let failed = false;
    vi.mocked(fetch).mockImplementation(async (raw, init) => {
      if (String(raw).includes("cost-draft") && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        if (body.action === "save" && body.draft.costAmount === "1.00") { delayed = { raw, init }; return gate.promise; }
        if (body.action === "save" && body.draft.costAmount === "2.00") { failed = true; return response({}, 503); }
      }
      return fetcher(raw, init);
    });
    await input("#receiving-cost-amount", "1.00"); await input("#receiving-cost-amount", "2.00");
    expect((host.querySelector("#receiving-cost-amount") as HTMLInputElement).value).toBe("2.00");
    expect(requestWorkspaceNavigation("/pilot/service")).toBe(false);
    const unload = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(unload); expect(unload.defaultPrevented).toBe(true);
    // The receiving form no longer links away to service; every workspace link that remains goes through requestWorkspaceNavigation (checked above).
    expect(host.querySelector('a[href*="/pilot/service"]')).toBeNull();
    const reload = [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Check my access again")!; expect(reload.disabled).toBe(true);
    await act(async () => reload.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Close action panel"]')!.click());
    expect(host.querySelector('[aria-expanded="true"]')).not.toBeNull();
    expect(vi.mocked(fetch).mock.calls.filter(call => String(call[0]).includes("/catalog"))).toHaveLength(1);
    await act(async () => gate.resolve(await fetcher(delayed!.raw, delayed!.init)));
    expect(failed).toBe(true); expect(record?.draft.costAmount).toBe("1.00"); expect((host.querySelector("#receiving-cost-amount") as HTMLInputElement).value).toBe("2.00");
    expect(reload.disabled).toBe(true); expect(host.textContent).toContain("Try keeping the cost again");
    const rawStores = Array.from({ length: localStorage.length }, (_, index) => localStorage.getItem(localStorage.key(index)!)).join(); expect(rawStores).not.toMatch(/1\.00|2\.00|costAmount|costMinor|costCurrency/);
    vi.mocked(fetch).mockImplementation(fetcher); await click("Try keeping the cost again"); expect(record?.draft.costAmount).toBe("2.00"); expect(reload.disabled).toBe(false);
    expect(requestWorkspaceNavigation("/pilot/service")).toBe(true);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Close action panel"]')!.click()); expect(host.querySelector('[aria-expanded="true"]')).toBeNull();
    await click("Check my access again"); expect((host.querySelector("#receiving-cost-amount") as HTMLInputElement).value).toBe("2.00");
  });
  it("blocks programmatic reload synchronously while two edits are queued and refuses late setters during preparation", async () => {
    await mount(); await startCost(); const gate = deferredResponse(); let delayed: { raw: string | URL | Request; init?: RequestInit } | null = null;
    vi.mocked(fetch).mockImplementation(async (raw, init) => { const body = init?.body ? JSON.parse(String(init.body)) : null;
      if (String(raw).includes("cost-draft") && body?.action === "save" && body.draft.costAmount === "1.00") { delayed = { raw, init }; return gate.promise; } return fetcher(raw, init); });
    await act(async () => { value.cost.setAmount("1.00"); value.cost.setAmount("2.00"); await value.reloadContext(); });
    expect(value.cost.draft?.costAmount).toBe("2.00"); expect(value.cost.outstanding).toBe(2); expect(vi.mocked(fetch).mock.calls.filter(call => String(call[0]).includes("/catalog"))).toHaveLength(1);
    await act(async () => gate.resolve(await fetcher(delayed!.raw, delayed!.init))); expect(value.cost.outstanding).toBe(0); expect(value.cost.retentionUncertain).toBe(false);
    await act(async () => value.cost.setConfirmed(true));
    const prepareGate = deferredResponse(), prepareEntered = signal<void>(); let preparing: { raw: string | URL | Request; init?: RequestInit } | null = null;
    vi.mocked(fetch).mockImplementation(async (raw, init) => { const body = init?.body ? JSON.parse(String(init.body)) : null; if (body?.action === "prepare") { preparing = { raw, init }; prepareEntered.resolve(); return prepareGate.promise; } return fetcher(raw, init); });
    let finish: Promise<void> | null = null; await act(async () => { finish = value.confirm(event); await prepareEntered.promise; });
    expect(preparing).not.toBeNull(); expect(value.cost.phase).toBe("preparing");
    await act(async () => { value.cost.setAmount("99.99"); value.cost.setCurrency("EUR"); value.cost.setConfirmed(false); await value.reloadContext(); });
    expect(value.cost.draft).toMatchObject({ costAmount: "2.00", costCurrency: "USD", costConfirmed: true }); expect(requestWorkspaceNavigation("/pilot/service")).toBe(false);
    await act(async () => { prepareGate.resolve(await fetcher(preparing!.raw, preparing!.init)); await finish; });
    expect(receiptSubmissionSchema.parse(submissions[0]).cost).toEqual({ costMinor: "200", currency: "USD", basis: "per_package" }); expect(value.cost.retentionUncertain).toBe(false);
  });
  it("abandons only an unsubmitted private cost review for a zero accepted row, without a receipt", async () => {
    await mount(); await startCost(); await act(async () => value.setPackageCount("0"));
    await act(async () => value.delivery.edit({ excluded: "1", disposition: "excluded", note: "Rejected package" })); await act(async () => value.delivery.confirm());
    await act(async () => value.confirm(event)); expect(submissions).toEqual([]); expect(record?.state).toBe("abandoned"); expect(value.cost.draft).toBeNull(); expect(value.delivery.draft?.rows[0].status).toBe("zero");
  });
});

function signal<T>() { let resolve!: (value: T | PromiseLike<T>) => void, reject!: (reason?: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
async function visible() { await act(async () => { Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" }); document.dispatchEvent(new Event("visibilitychange")); Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" }); document.dispatchEvent(new Event("visibilitychange")); }); }
function interceptOnce(predicate: (url: string, body: Record<string, unknown> | null, init?: RequestInit) => boolean, serverFirst = false) {
  const entered = signal<void>(), held = signal<Response>(); let used = false;
  vi.mocked(fetch).mockImplementation(async (raw, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (!used && predicate(String(raw), body, init)) { used = true; const answer = serverFirst ? await fetcher(raw, init) : undefined; entered.resolve(); const released = await held.promise; return answer ?? released; }
    return fetcher(raw, init);
  }); return { entered: entered.promise, resolve: held.resolve, reject: held.reject };
}
async function failedLatest() {
  await mount(); await startCost(); await act(async () => value.cost.setAmount("1.00"));
  const fail = interceptOnce((_url, body) => body?.action === "save");
  await act(async () => { value.cost.setAmount("2.00"); await fail.entered; });
  await act(async () => fail.resolve(response({}, 503)));
  expect(record?.draft.costAmount).toBe("1.00"); expect(value.cost.draft?.costAmount).toBe("2.00"); expect(value.cost.blocked).toBe(true);
}
async function replaceActor(next: string, amount = "9.00") {
  const prior = record!; actor = next;
  const partition = identity(); record = privateCostRecordSchema.parse({ ...prior, id: id(next === id(99) ? 200 : 201), revision: 1, state: "draft", scope: partition,
    draft: { ...prior.draft, scope: partition, sourceRef: "Replacement", costAmount: amount }, submission: null });
  // The device keeps a reference to the cost that this actor's server now holds.
  saveCostPointer(record);
  await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
  expect(value.cost.draft?.costAmount).toBe(amount);
}
const retainedSubmission = () => ({ operationKey: value.cost.draft!.attempt!.operationKey, approvalId: candidate.approvalId, packageId: candidate.packageId, packageCount: 1, packageVolumeMl: 750, sourceRef: "Normalized A", expectedActorUserId: scope.actorUserId });
describe("C8/C9 actual visibility bridge continuity", () => {
  it("hides held context then permission, restores latest failed2 not server1, and preserves delivery/base until explicit retention retry", async () => {
    await failedLatest(); const delivery = value.delivery.draft, base = value.getCurrentReview();
    const contextGate = interceptOnce(url => url.includes("/catalog")); await visible(); await contextGate.entered;
    expect(value.cost.draft).toBeNull(); expect(value.cost.record).toBeNull(); expect(value.pending).toBeNull(); expect(value.recorded).toBeNull(); expect(value.delivery.draft).toBeNull();
    expect(value.delivery.edit({ arrived: "99" })).toBe(false); expect(value.delivery.importText("invalid")).toBe(false); expect(value.delivery.draft).toBeNull(); expect(value.delivery.retryRetention()).toBe(false);
    const permissionGate = interceptOnce(url => url.includes("cost-permission"));
    await act(async () => { contextGate.resolve(response({ scope })); await permissionGate.entered; });
    expect(value.cost.draft).toBeNull(); expect(value.cost.allowed).toBe(false);
    await act(async () => permissionGate.resolve(response({ scope: identity(), canEnterAndViewCost: true })));
    expect(value.cost.draft?.costAmount).toBe("2.00"); expect(value.cost.blocked).toBe(true); expect(value.delivery.draft).toEqual(delivery); expect(value.getCurrentReview()).toEqual(base);
    expect(record?.draft.costAmount).toBe("1.00"); expect(requestWorkspaceNavigation("/pilot/count")).toBe(false);
    await act(async () => value.cost.retryRetention()); expect(record?.draft.costAmount).toBe("2.00"); expect(value.cost.blocked).toBe(false);
    expect(Array.from({ length: localStorage.length }, (_, n) => localStorage.getItem(localStorage.key(n)!)).join()).not.toMatch(/2\.00|costMinor|costAmount|costCurrency/);
  });
  it.each(["context", "permission"])("keeps hidden memory after %s transport failure and recovers through dedicated access retry", async stage => {
    await failedLatest(); const held = interceptOnce(url => url.includes(stage === "context" ? "/catalog" : "cost-permission")); await visible(); await held.entered;
    await act(async () => held.reject(new Error("offline"))); expect(value.context.kind).toBe("unavailable"); expect(value.cost.draft).toBeNull(); expect(value.cost.blocked).toBe(true);
    vi.mocked(fetch).mockImplementation(fetcher); await act(async () => value.retryCheckingAccess());
    expect(value.cost.draft?.costAmount).toBe("2.00"); expect(value.cost.blocked).toBe(true); expect(record?.draft.costAmount).toBe("1.00");
  });
  it.each(["changed", "false", "401", "403"])("purges private state on confirmed %s during visibility without plaintext fallback", async reason => {
    await failedLatest();
    const held = interceptOnce(url => url.includes(reason === "changed" ? "/catalog" : "cost-permission")); await visible(); await held.entered;
    await act(async () => held.resolve(reason === "changed" ? response({ scope: { ...scope, actorUserId: id(99) } }) : reason === "false" ? response({ scope: identity(), canEnterAndViewCost: false }) : response({}, Number(reason))));
    expect(value.cost.draft).toBeNull(); expect(value.cost.record).toBeNull(); expect(value.recorded).toBeNull();
    await act(async () => value.confirm(event)); expect(submissions).toEqual([]);
  });
  it("parks the original save queue behind fresh authorization without making verification await it", async () => {
    await mount(); await startCost();
    const first = signal<Response>(), firstEntered = signal<void>(), secondEntered = signal<void>(), permission = signal<Response>(), permissionEntered = signal<void>(); let holdPermission = false;
    vi.mocked(fetch).mockImplementation(async (raw, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      if (body?.action === "save" && body.draft.costAmount === "1.00") { const answer = await fetcher(raw, init); firstEntered.resolve(); await first.promise; return answer; }
      if (body?.action === "save" && body.draft.costAmount === "2.00") secondEntered.resolve();
      if (holdPermission && String(raw).includes("cost-permission")) { permissionEntered.resolve(); return permission.promise; }
      return fetcher(raw, init);
    });
    await act(async () => { value.cost.setAmount("1.00"); await firstEntered.promise; }); await act(async () => value.cost.setAmount("2.00"));
    holdPermission = true; await visible(); await permissionEntered.promise;
    await act(async () => first.resolve(response({}))); expect(value.cost.outstanding).toBe(2); expect(record?.draft.costAmount).toBe("1.00"); expect(value.cost.draft).toBeNull();
    await act(async () => { permission.resolve(response({ scope: identity(), canEnterAndViewCost: true })); await secondEntered.promise; });
    expect(value.cost.draft?.costAmount).toBe("2.00"); expect(record?.draft.costAmount).toBe("2.00"); expect(value.cost.outstanding).toBe(0); expect(value.cost.retentionUncertain).toBe(false);
  });
  it("offers the dedicated access retry in the real client and reveals the failed latest edit only after fresh proof", async () => {
    await fullCost(); await input("#receiving-cost-amount", "1.00"); const failed = interceptOnce((_url, body) => body?.action === "save");
    await act(async () => { const element = host.querySelector<HTMLInputElement>("#receiving-cost-amount")!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, "2.00"); element.dispatchEvent(new Event("input", { bubbles: true })); await failed.entered; });
    await act(async () => failed.resolve(response({}, 503)));
    const held = interceptOnce(url => url.includes("/catalog")); await visible(); await held.entered;
    expect(host.querySelector("#receiving-cost-amount")).toBeNull(); await act(async () => held.reject(new Error("offline")));
    expect(host.textContent).toContain("Retry checking access"); expect(host.textContent).not.toContain("USD 2.00");
    vi.mocked(fetch).mockImplementation(fetcher); await click("Retry checking access");
    expect(host.querySelector<HTMLInputElement>("#receiving-cost-amount")!.value).toBe("2.00"); expect(host.textContent).toContain("Try keeping the cost again"); expect(record?.draft.costAmount).toBe("1.00");
  });
  it("cancels an outer confirmation at visibility even after matching identity is verified", async () => {
    await mount(); await startCost(); const held = interceptOnce(url => url.includes("cost-permission"));
    let result: Promise<void> = Promise.resolve(); await act(async () => { result = value.confirm(event); await held.entered; });
    await visible(); expect(value.cost.draft?.costAmount).toBe("0.00");
    await act(async () => { held.resolve(response({ scope: identity(), canEnterAndViewCost: true })); await result; });
    expect(submissions).toEqual([]); expect(value.cost.blocked).toBe(true); expect(value.delivery.draft?.rows[0].status).toBe("prepared");
  });
  it("masks a private acknowledgement during verification and purges it after denial", async () => {
    await mount(); await startCost(); await act(async () => value.confirm(event)); expect(value.recorded?.canonicalSubmission).toContain('"cost"');
    const held = interceptOnce(url => url.includes("/catalog")); await visible(); await held.entered; expect(value.recorded).toBeNull();
    await act(async () => held.resolve(response({ scope }))); expect(value.recorded?.canonicalSubmission).toContain('"cost"');
    allowed = false; await visible(); expect(value.recorded).toBeNull(); expect(value.cost.draft).toBeNull();
  });
  it("rejects a self-consistent prepare response that changes the original private request", async () => {
    await mount(); await startCost();
    vi.mocked(fetch).mockImplementation(async (raw, init) => {
      const result = await fetcher(raw, init), body = init?.body ? JSON.parse(String(init.body)) : null;
      if (body?.action !== "prepare") return result;
      const data = await result.json(); data.record.draft.costAmount = "99.00"; data.record.submission.cost.costMinor = "9900"; return response(data);
    });
    await act(async () => value.confirm(event)); expect(submissions).toEqual([]); expect(value.cost.blocked).toBe(true); expect(value.cost.record?.state).toBe("draft");
  });
  it("retains a prepared exact private request across repeated visibility and never automatically dispatches it", async () => {
    await mount(); await startCost(); loseAck = true; await act(async () => value.confirm(event)); const original = value.pending;
    const held = interceptOnce(url => url.includes("/catalog")); await visible(); await held.entered; const latest = interceptOnce(url => url.includes("/catalog")); await visible(); await latest.entered;
    expect(value.pending).toBeNull(); expect(value.hasBoundPending).toBe(true);
    await act(async () => held.resolve(response({ scope }))); expect(value.pending).toBeNull();
    await act(async () => latest.resolve(response({ scope })));
    expect(value.pending).toEqual(original); expect(submissions).toHaveLength(1);
  });
});
describe("C8 abandoning a prepared private request that can no longer commit", () => {
  it("releases the prepared server draft, clears the pending binding and lets a new cost review start", async () => {
    await mount(); await startCost(); await act(async () => value.cost.setConfirmed(true));
    await act(async () => { await value.cost.prepare(retainedSubmission()); });
    expect(record?.state).toBe("prepared"); expect(value.pending).not.toBeNull();
    let ok = false; await act(async () => { ok = await value.cost.abandon(); });
    expect(ok).toBe(true); expect(writes.at(-1)).toMatchObject({ action: "abandon" });
    expect(record).toMatchObject({ state: "abandoned", submission: null }); expect(value.pending).toBeNull(); expect(value.cost.draft).toBeNull(); expect(submissions).toEqual([]);
    await startCost(); expect(value.cost.draft).not.toBeNull();
  });
});
describe("C8 discarding a prepared request also releases its delivery row", () => {
  it("returns the frozen row to review so nothing records cost-free without a fresh explicit confirmation", async () => {
    await mount(); await startCost();
    vi.mocked(fetch).mockImplementation(async (raw, init) => new URL(String(raw), "http://localhost").pathname === "/api/pilot/receiving" ? (submissions.push(JSON.parse(String(init?.body))), response({ code: "stock_operation_conflict", message: "Conflict" }, 409)) : fetcher(raw, init));
    await act(async () => value.confirm(event));
    expect(record?.state).toBe("prepared"); expect(value.delivery.row?.status).toBe("prepared"); expect(submissions).toHaveLength(1);
    const before = value.delivery.row!;
    await act(async () => { await value.cost.abandon(); });
    expect(record).toMatchObject({ state: "abandoned", submission: null }); expect(value.pending).toBeNull();
    expect(value.delivery.row).toMatchObject({ status: "review", submission: null, confirmedRevision: null, operationKey: before.operationKey, revision: before.revision + 1 });
    await act(async () => value.confirm(event)); expect(submissions).toHaveLength(1);
    await act(async () => value.delivery.confirm()); expect(value.delivery.row?.confirmedRevision).toBe(value.delivery.row?.revision);
  });
  it("keeps a receipt with a cost locked when its wine is no longer approved, until the person discards the cost", async () => {
    await mount(); await startCost();
    vi.mocked(fetch).mockImplementation(async (raw, init) => new URL(String(raw), "http://localhost").pathname === "/api/pilot/receiving" ? (submissions.push(JSON.parse(String(init?.body))), response({ code: "stock_approval_unavailable", message: "Unavailable" }, 503)) : fetcher(raw, init));
    await act(async () => value.confirm(event));
    expect(submissions).toHaveLength(1); expect(submissions[0]).toMatchObject({ operationKey: record!.submission!.operationKey, costRecord: { id: record!.id, revision: record!.revision } }); expect(value.notice).toBe("Unavailable");
    expect(record?.state).toBe("prepared"); expect(value.pending).not.toBeNull(); expect(value.delivery.row?.status).toBe("prepared"); expect(value.recoveryBlocked).toBe(false);
    await act(async () => { await value.cost.abandon(); });
    expect(value.pending).toBeNull(); expect(value.delivery.row?.status).toBe("review"); expect(value.sourceRef).toBe("Invoice");
  });
  it("keeps a cost that is added after a refusal, also when another tab put the refused copy back before the reload", async () => {
    await mount(); await act(async () => value.setQuery("Wine")); await act(async () => value.search(event)); await act(async () => value.setSourceRef("Invoice"));
    await act(async () => value.delivery.edit({ planned: "1", arrived: "1", excluded: "0" })); await act(async () => value.delivery.confirm());
    let copy: [string, string] | null = null;
    vi.mocked(fetch).mockImplementation(async (raw, init) => { if (new URL(String(raw), "http://localhost").pathname !== "/api/pilot/receiving") return fetcher(raw, init);
      const key = Object.keys(localStorage).find((name) => name.startsWith("terroir:pending-receipt:"))!; copy = [key, localStorage.getItem(key)!]; return response({ code: "stock_approval_unavailable", message: "Unavailable" }, 503); });
    await act(async () => value.confirm(event)); expect(value.delivery.row?.status).toBe("review"); localStorage.setItem(...copy!); vi.mocked(fetch).mockImplementation(fetcher);
    await act(async () => value.search(event)); await act(async () => value.cost.enable()); await act(async () => value.cost.setAmount("2.00")); await vi.waitFor(() => expect(record?.draft.costAmount).toBe("2.00"));
    await act(async () => root!.unmount()); host.remove(); await mount();
    expect(value.recoveryBlocked).toBe(false); expect(value.pending).toBeNull(); expect(value.cost.draft?.costAmount).toBe("2.00"); expect(localStorage.getItem(copy![0])).toBeNull();
  });
});
describe("C8 discard when the delivery row cannot be released", () => {
  it("still abandons the server request but blocks receiving with a notice instead of leaving a silent frozen row", async () => {
    await mount(); await startCost();
    vi.mocked(fetch).mockImplementation(async (raw, init) => new URL(String(raw), "http://localhost").pathname === "/api/pilot/receiving" ? (submissions.push(JSON.parse(String(init?.body))), response({ code: "stock_operation_conflict", message: "Conflict" }, 409)) : fetcher(raw, init));
    await act(async () => value.confirm(event));
    expect(value.delivery.row?.status).toBe("prepared"); expect(value.recoveryBlocked).toBe(false);
    const set = localStorage.setItem.bind(localStorage);
    const failing = vi.spyOn(localStorage, "setItem").mockImplementation((key: string, data: string) => { if (key.includes(":delivery:")) throw new Error("quota"); return set(key, data); });
    try { await act(async () => { await value.cost.abandon(); }); } finally { failing.mockRestore(); }
    expect(record).toMatchObject({ state: "abandoned", submission: null });
    expect(value.recoveryBlocked).toBe(true); expect(value.notice).toContain("couldn’t open its row for changes again");
    expect(value.delivery.blocked).toBe(true); expect(submissions).toHaveLength(1);
    // Once storage recovers and the delivery review is unblocked, the discard still has to be finished, so receiving stays blocked.
    await act(async () => { value.delivery.retryRetention(); }); expect(value.delivery.blocked).toBe(false); expect(value.recoveryBlocked).toBe(true);
  });
});
describe("C8 captured ownership after every asynchronous intent boundary", () => {
  it.each(["prepare", "abandon", "retryRetention"] as const)("cancels A %s after held queue even through A→B→A", async intent => {
    await mount(); await startCost(); const submission = retainedSubmission();
    const held = interceptOnce((_url, body) => body?.action === "save", true);
    await act(async () => { value.cost.setAmount("1.00"); await held.entered; });
    let result: Promise<unknown> = Promise.resolve(); await act(async () => { result = intent === "prepare" ? value.cost.prepare(submission).catch(() => false) : value.cost[intent](); });
    await replaceActor(id(99)); await replaceActor(scope.actorUserId, "8.00"); const before = JSON.stringify(value.cost.record), writeCount = writes.length;
    await act(async () => { held.resolve(response({})); await result; });
    expect(JSON.stringify(value.cost.record)).toBe(before); expect(value.cost.draft?.costAmount).toBe("8.00"); expect(writes).toHaveLength(writeCount); expect(value.cost.phase).toBe("idle"); expect(submissions).toEqual([]);
  });
  it.each(["prepare", "abandon", "retryRetention"] as const)("cancels %s after held fresh permission before touching B", async intent => {
    await mount(); await startCost(); const submission = retainedSubmission(); const held = interceptOnce(url => url.includes("cost-permission"));
    let result: Promise<unknown> = Promise.resolve(); await act(async () => { result = intent === "prepare" ? value.cost.prepare(submission).catch(() => false) : value.cost[intent](); await held.entered; });
    await replaceActor(id(99)); const before = JSON.stringify(value.cost.record), writeCount = writes.length;
    await act(async () => { held.resolve(response({ scope: { actorUserId: scope.actorUserId, businessId: scope.businessId, venueId: scope.venueId }, canEnterAndViewCost: true })); await result; });
    expect(JSON.stringify(value.cost.record)).toBe(before); expect(writes).toHaveLength(writeCount); expect(value.cost.phase).toBe("idle");
  });
  it.each(["normalized-save", "prepare-response", "abandon-response", "recovery-read", "retry-save"])("cancels %s at soft verification even when the same identity returns", async boundary => {
    await mount(); await startCost(); const submission = retainedSubmission();
    const held = interceptOnce((url, body, init) => boundary === "recovery-read" ? url.includes("cost-draft") && init?.method !== "POST" : body?.action === (boundary === "prepare-response" ? "prepare" : boundary === "abandon-response" ? "abandon" : "save"), true);
    let result: Promise<unknown> = Promise.resolve(); await act(async () => { result = boundary === "abandon-response" ? value.cost.abandon() : boundary.startsWith("recovery") || boundary === "retry-save" ? value.cost.retryRetention() : value.cost.prepare(submission).catch(() => false); await held.entered; });
    const before = JSON.stringify(value.cost.record), writesBefore = writes.length;
    await visible(); expect(value.cost.canExposePrivate).toBe(true); expect(value.cost.blocked).toBe(true);
    await act(async () => { held.resolve(response({})); await result; });
    expect(JSON.stringify(value.cost.record)).toBe(before); expect(writes).toHaveLength(writesBefore); expect(value.cost.phase).toBe("idle"); expect(submissions).toEqual([]);
  });
  it.each(["normalized-save", "prepare-response", "abandon-response", "recovery-read", "retry-save"])("leaves replacement ownership untouched after %s", async boundary => {
    await mount(); await startCost(); const submission = retainedSubmission();
    const held = interceptOnce((url, body, init) => boundary === "recovery-read" ? url.includes("cost-draft") && init?.method !== "POST" : body?.action === (boundary === "prepare-response" ? "prepare" : boundary === "abandon-response" ? "abandon" : "save"), true);
    let result: Promise<unknown> = Promise.resolve(); await act(async () => { result = boundary === "abandon-response" ? value.cost.abandon() : boundary.startsWith("recovery") || boundary === "retry-save" ? value.cost.retryRetention() : value.cost.prepare(submission).catch(() => false); await held.entered; });
    await replaceActor(id(99)); const before = JSON.stringify(value.cost.record), writeCount = writes.length;
    await act(async () => { held.resolve(response({})); await result; });
    expect(JSON.stringify(value.cost.record)).toBe(before); expect(writes).toHaveLength(writeCount); expect(value.cost.phase).toBe("idle"); expect(submissions).toEqual([]);
  });
});
describe("checking access again", () => {
  const again = () => [...host.querySelectorAll("button")].some(button => button.textContent === "Check my access again");
  it("is offered only while receiving access is not confirmed", async () => {
    await mount(true); expect(again()).toBe(false);
    await act(async () => root!.unmount()); root = null; host.remove();
    access.read = async () => { throw new Error("access read failed"); };
    await mount(true); expect(again()).toBe(true);
  });
});
describe("receiving access that ends while a private review is not kept", () => {
  it("keeps the retry within reach, saves nothing new, and closes once the review is kept", async () => {
    // A finished review from before keeps the screen open while access is still being read.
    await mount(true); await input("#receiving-query", "Wine"); await click("Find wine");
    await act(async () => root!.unmount()); root = null; host.remove();
    let deny: () => void = () => {};
    access.read = () => new Promise((resolve) => { deny = () => resolve({ canReceive: false, canCorrect: false }); });
    await mount(true);
    if (!host.querySelector("#receiving-source")) { await input("#receiving-query", "Wine"); await click("Find wine"); }
    let failing = true;
    vi.mocked(fetch).mockImplementation(async (raw, init) => failing && String(raw).includes("cost-draft") && init?.method === "POST" ? response({}, 503) : fetcher(raw, init));
    await click("Add optional cost per package");
    await act(async () => { deny(); });
    const confirm = () => host.querySelector("[data-pilot-receiving-confirm]");
    const retry = () => [...host.querySelectorAll("button")].find(button => button.textContent === "Try keeping the cost again");
    expect(host.textContent).toContain("Keep this page open until your entries below are kept.");
    expect(confirm()).toBeNull(); expect(host.querySelector<HTMLInputElement>("#receiving-query")?.disabled).toBe(true);
    expect(host.querySelector<HTMLInputElement>("#receiving-count")?.disabled).toBe(true);
    expect(retry()?.disabled).toBe(false); expect(requestWorkspaceNavigation("/pilot/today")).toBe(false);
    failing = false; await act(async () => retry()!.click());
    expect(host.querySelector("[data-pilot-receiving-no-receive]")).not.toBeNull();
    expect(requestWorkspaceNavigation("/pilot/today")).toBe(true); expect(submissions).toEqual([]);
  });
  it("keeps the retry when changing the search cleared the chosen wine", async () => {
    await mount(true); await input("#receiving-query", "Wine"); await click("Find wine");
    await act(async () => root!.unmount()); root = null; host.remove();
    let deny: () => void = () => {};
    access.read = () => new Promise((resolve) => { deny = () => resolve({ canReceive: false, canCorrect: false }); });
    await mount(true);
    if (!host.querySelector("#receiving-source")) { await input("#receiving-query", "Wine"); await click("Find wine"); }
    await click("Add optional cost per package"); expect(record).not.toBeNull();
    let failing = true;
    vi.mocked(fetch).mockImplementation(async (raw, init) => failing && String(raw).includes("cost-draft") && init?.method === "POST" ? response({}, 503) : fetcher(raw, init));
    await input("#receiving-query", "Another wine"); await act(async () => { deny(); });
    const retry = () => [...host.querySelectorAll("button")].find(button => button.textContent === "Try keeping the cost again");
    expect(host.querySelector("#receiving-source")).toBeNull(); expect(requestWorkspaceNavigation("/pilot/today")).toBe(false);
    expect(retry()?.disabled).toBe(false);
    failing = false; await act(async () => retry()!.click());
    expect(requestWorkspaceNavigation("/pilot/today")).toBe(true); expect(submissions).toEqual([]);
  });
});
