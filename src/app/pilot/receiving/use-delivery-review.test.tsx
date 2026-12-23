import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { useDeliveryReview } from "./use-delivery-review";
import { addRefusedReceipt } from "./pending-receipt";
import type { ReceivingDraft } from "@/domains/pilot/receiving/review-draft";
import { scopeStorageKey } from "@/domains/pilot/receiving/review-draft";
import { editDeliveryRow, newDeliveryRow, prepareDeliveryRow, recordDeliveryRow, confirmDeliveryRow, deliveryDraftSchema, emptyDelivery } from "@/domains/pilot/receiving/delivery-review";
import { deliveryRow, deliverySubmission } from "@/domains/pilot/receiving/delivery.fixtures.test-helper";
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { actorUserId: id(1), businessId: id(2), venueId: id(3), businessName: "B", venueName: "V", role: "owner" };
const candidate = { approvalId: id(4), packageId: id(5), producerName: "Producer", wineName: "Wine", vintageKind: "unknown" as const, vintageYear: null, packageKind: "bottle", volumeMl: 750, countryCode: null, canonicalIdentity: "wine" };
const base: ReceivingDraft = { version: 1, scope: { actorUserId: scope.actorUserId, businessId: scope.businessId, venueId: scope.venueId }, query: "Wine", packageCount: "1", sourceRef: "Invoice", attempt: { candidate, operationKey: id(6) } };
let view: ReturnType<typeof useDeliveryReview>, root: Root | null; const restore = vi.fn();
let pending: Parameters<typeof useDeliveryReview>[1] = null;
function Harness() { const delivery = useDeliveryReview(scope, pending, restore, () => base); useEffect(() => { view = delivery; }); return <output>{delivery.draft?.rows.length ?? "hidden"}</output>; }
async function mount() { const host = document.createElement("div"); document.body.append(host); root = createRoot(host); await act(async () => root!.render(<Harness />)); }
async function suspend(reason = "visibility") { await act(async () => window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason } }))); }
beforeEach(() => { (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear(); restore.mockReset(); pending = null; });
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; vi.restoreAllMocks(); });
describe("releasing a request from a full list", () => {
 it("returns an ordinary prepared row to review when a saved restored request already makes room for the 101st row", async () => {
  const legacy = { ...newDeliveryRow(id(31), 1, "Restored wine", "Restored ref"), accepted: "1", candidate, operationKey: id(31), status: "legacy_pending" as const,
    submission: { ...deliverySubmission(), operationKey: id(31), packageCount: 1, sourceRef: "Restored ref" } };
  const recorded = recordDeliveryRow(legacy, legacy.submission, { operationKey: id(31), receiptId: id(32), committedAt: "2026-10-15T00:00:00Z" });
  const row = deliveryRow(), prepared = prepareDeliveryRow(confirmDeliveryRow(row), deliverySubmission(row));
  const fillers = Array.from({ length: 99 }, (_, index) => newDeliveryRow(id(100 + index), index + 3, `Wine ${index}`, `INV-${index}`));
  const draft = deliveryDraftSchema.parse({ ...emptyDelivery(base.scope), kind: "csv", rows: [recorded, prepared, ...fillers], activeRowId: null });
  expect(draft.rows).toHaveLength(101);
  localStorage.setItem(scopeStorageKey(base.scope, "delivery"), JSON.stringify(draft)); await mount();
  expect(view.draft?.rows).toHaveLength(101);
  await act(async () => { expect(view.release(row.operationKey!)).toBe(true); });
  expect(view.draft?.rows).toHaveLength(101); expect(view.draft?.rows.find(item => item.id === row.id)?.status).toBe("review"); expect(view.blocked).toBe(false);
 });
});
describe("delivery hidden snapshot continuity", () => {
 it("does not apply a failed row selection after retry while the parent still displays the original row", async () => {
  await mount();
  const key = scopeStorageKey(base.scope, "delivery"), first = view.draft!;
  localStorage.setItem(key, JSON.stringify({ ...first, rows: [...first.rows, newDeliveryRow(id(7), 2, "Second wine", "Second invoice")] }));
  await act(async () => root!.unmount()); root = null; await mount();
  const originalRow = view.row!, calls = restore.mock.calls.length;
  const failed = vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => { throw new Error("storage full"); });
  await act(async () => { expect(view.select(id(7))).toBe(false); });
  expect(view.row?.id).toBe(originalRow.id); expect(view.blocked).toBe(true); expect(restore).toHaveBeenCalledTimes(calls);
  failed.mockRestore(); await act(async () => { expect(view.retryRetention()).toBe(true); });
  expect(view.row?.id).toBe(originalRow.id); expect(restore).toHaveBeenCalledTimes(calls);
  await act(async () => { expect(view.select(id(7))).toBe(true); });
  expect(view.row?.id).toBe(id(7)); expect(restore.mock.calls.at(-1)?.[0].id).toBe(id(7));
 });
 it("keeps the original rows on a failed explicit clear and retry until clear succeeds", async () => {
  await mount(); const original = view.draft;
  const failed = vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => { throw new Error("storage full"); });
  await act(async () => { expect(view.clear()).toBe(false); });
  expect(view.draft).toEqual(original); expect(view.blocked).toBe(true);
  failed.mockRestore(); await act(async () => { expect(view.retryRetention()).toBe(true); });
  expect(view.draft).toEqual(original); expect(view.blocked).toBe(false);
  await act(async () => { expect(view.clear()).toBe(true); }); expect(view.draft?.rows).toEqual([]);
 });
 it("keeps conflicting entered text in memory and never adopts another tab's newer basis on retry", async () => {
  await mount();
  const key = scopeStorageKey(base.scope, "delivery"), initial = view.draft!;
  const newer = { ...initial, rows: [editDeliveryRow(initial.rows[0], { note: "Other tab's newer observation" })] };
  const newerRaw = JSON.stringify(newer); localStorage.setItem(key, newerRaw);
  await act(async () => { expect(view.edit({ planned: "9" })).toBe(false); });
  expect(view.blocked).toBe(true); expect(view.row?.planned).toBe("9");
  await suspend(); expect(view.draft).toBeNull(); await act(async () => view.resumeAccess());
  expect(view.row?.planned).toBe("9");
  await act(async () => { expect(view.retryRetention()).toBe(false); expect(view.clear()).toBe(false); });
  expect(view.row?.planned).toBe("9"); expect(localStorage.getItem(key)).toBe(newerRaw);
 });
 it("keeps failed latest rows and blocks every mutation until parent resumes the same partition", async () => {
  await mount(); const originalCalls = restore.mock.calls.length;
  const broken = vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => { throw new Error("storage full"); });
  await act(async () => { expect(view.edit({ planned: "2" })).toBe(false); }); const retained = view.draft;
  expect(view.blocked).toBe(true); await suspend(); await suspend();
  expect(view.draft).toBeNull(); expect(view.row).toBeNull(); expect(view.canLeave()).toBe(false);
  await act(async () => { expect(view.edit({ arrived: "99" })).toBe(false); expect(view.importText("bad")).toBe(false); expect(view.clear()).toBe(false); expect(view.select(id(6))).toBe(false); expect(view.retryRetention()).toBe(false); expect(view.confirm()).toBe(false); expect(view.zero()).toBe(false); });
  expect(view.draft).toBeNull(); await act(async () => view.resumeAccess());
  expect(view.draft).toEqual(retained); expect(view.blocked).toBe(true); expect(restore).toHaveBeenCalledTimes(originalCalls);
  broken.mockRestore(); await act(async () => { expect(view.retryRetention()).toBe(true); }); expect(view.draft).toEqual(retained); expect(view.blocked).toBe(false);
 });
 it("keeps prepared operation, row revision and active selection without invoking base restore", async () => {
  await mount(); await act(async () => { view.edit({ planned: "1", arrived: "1", excluded: "0" }); view.confirm(); });
  const submission = { operationKey: id(6), approvalId: candidate.approvalId, packageId: candidate.packageId, packageCount: 1, packageVolumeMl: 750, sourceRef: "Invoice", expectedActorUserId: scope.actorUserId };
  await act(async () => { expect(view.prepare(submission)).toBe(true); }); const retained = view.draft, calls = restore.mock.calls.length;
  await suspend(); expect(view.draft).toBeNull(); expect(view.prepare(submission)).toBe(false); await act(async () => view.resumeAccess());
  expect(view.draft).toEqual(retained); expect(view.row?.status).toBe("prepared"); expect(restore).toHaveBeenCalledTimes(calls);
  expect(Array.from({ length: localStorage.length }, (_, n) => localStorage.getItem(localStorage.key(n)!)).join()).not.toMatch(/costAmount|costCurrency|costMinor/);
 });
 it("keeps the row as it was sent when opening it for another wine can't be kept, also on the next try", async () => {
  await mount(); await act(async () => { view.edit({ planned: "1", arrived: "1", excluded: "0" }); view.confirm(); });
  const submission = { operationKey: id(6), approvalId: candidate.approvalId, packageId: candidate.packageId, packageCount: 1, packageVolumeMl: 750, sourceRef: "Invoice", expectedActorUserId: scope.actorUserId };
  await act(async () => { expect(view.prepare(submission)).toBe(true); }); const sent = view.draft, calls = restore.mock.calls.length;
  const broken = vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => { throw new Error("storage full"); });
  await act(async () => { expect(view.rechoose(id(6))).toBe(false); }); expect(view.draft).toEqual(sent); expect(restore).toHaveBeenCalledTimes(calls);
  broken.mockRestore(); await act(async () => { expect(view.retryRetention()).toBe(true); });
  expect(JSON.parse(localStorage.getItem(scopeStorageKey(base.scope, "delivery"))!)).toEqual(sent);
 });
 it("never takes in a copy whose request was refused after the page read it", async () => {
  pending = { candidate, submission: { operationKey: id(6), approvalId: candidate.approvalId, packageId: candidate.packageId, packageCount: 1, packageVolumeMl: 750, sourceRef: "Invoice", expectedActorUserId: scope.actorUserId } };
  expect(addRefusedReceipt(scope, id(6))).toBe(true); await mount(); expect(view.draft?.rows).toEqual([]); expect(view.blocked).toBe(false);
 });
 it("holds the menu only while entries could be lost", async () => {
  const leave = () => window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", { cancelable: true, detail: { href: "/pilot" } }));
  const Unopened = () => { useDeliveryReview(null, null, restore, () => null); return null; };
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<Unopened />)); expect(leave()).toBe(true);
  await act(async () => root!.unmount()); await mount(); expect(leave()).toBe(true);
  vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => { throw new Error("storage full"); });
  await act(async () => { expect(view.edit({ planned: "2" })).toBe(false); }); expect(leave()).toBe(false);
  await suspend(); expect(leave()).toBe(false);
 });
 it("lets the person leave when the browser's storage is full before anything was entered", async () => {
  const leave = () => window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", { cancelable: true, detail: { href: "/pilot" } }));
  vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
  const Empty = () => { const delivery = useDeliveryReview(scope, null, restore, () => null); useEffect(() => { view = delivery; }); return null; };
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<Empty />));
  expect(view.blocked).toBe(true); expect(view.draft?.rows).toEqual([]); expect(view.canLeave()).toBe(true); expect(leave()).toBe(true);
 });
 it("treats unknown and plain session events as hard invalidation", async () => {
  await mount(); await suspend(); await suspend("unknown"); await act(async () => view.resumeAccess()); expect(view.draft).toBeNull();
  await act(async () => window.dispatchEvent(new Event("terroir:session-changed"))); expect(view.draft).toBeNull();
 });
});
