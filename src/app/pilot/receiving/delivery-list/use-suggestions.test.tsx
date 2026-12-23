import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deliveryCandidate, deliveryId as id, deliveryScope } from "@/domains/pilot/receiving/delivery.fixtures.test-helper";
import { editDeliveryRow, newDeliveryRow, type DeliveryPatch, type DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import type { useDeliveryReview } from "../use-delivery-review";
import { useSuggestions } from "./use-suggestions";

const scope = { ...deliveryScope, businessName: "Business", venueName: "Venue", role: "staff" };
let root: Root, kept: DeliveryRow[], active: string | null, answer: () => void, requests: AbortSignal[];
const rowOf = (n: number) => newDeliveryRow(id(n), n, `Same label ${n}`, "INV-7");
/** What `useDeliveryReview` gives: `draft` is from the last render, `keptRows` and `changeRows` see what was kept since. */
function delivery() {
  return { draft: { kind: "csv", sourceText: "", activeRowId: active, rows: kept }, keptRows: () => kept, keptRow: () => kept.find((row) => row.id === active) ?? null,
    changeRows: (ids: string[], change: (row: DeliveryRow) => DeliveryRow) => { try { kept = kept.map((row) => ids.includes(row.id) ? change(row) : row); return true; } catch { return false; } } } as unknown as ReturnType<typeof useDeliveryReview>;
}
let shown: ReturnType<typeof useSuggestions>;
function Screen({ value }: { value: ReturnType<typeof useDeliveryReview> }) { const current = useSuggestions(scope, value); useLayoutEffect(() => { shown = current; }); return null; }
const edit = (n: number, patch: DeliveryPatch) => { kept = kept.map((row) => row.id === id(n) ? editDeliveryRow(row, patch) : row); };
const chosen = () => kept.map((row) => row.candidate?.packageId ?? null);

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  kept = [rowOf(2), rowOf(3)]; active = null; requests = [];
  vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise<Response>((resolve) => {
    requests.push(init.signal!);
    answer = () => resolve(Response.json({ scope, matches: [2, 3].map((n) => ({ id: id(n), preselected: true, suggestions: [{ candidate: deliveryCandidate, differs: [], confirmable: true }] })) }));
  })));
  root = createRoot(document.createElement("div")); const value = delivery(); await act(async () => root.render(<Screen value={value} />));
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });
const answered = () => act(async () => { answer(); await new Promise((resolve) => setTimeout(resolve, 0)); });
const wine = deliveryCandidate.packageId;

it("fills in both rows when nothing changed", async () => { await answered(); expect(chosen()).toEqual([wine, wine]); });
it.each<[string, DeliveryPatch]>([
  ["search words", { product: "Other label" }], ["count", { accepted: "2" }], ["invoice number", { sourceRef: "INV-8" }], ["substitution", { disposition: "substitution" }],
])("leaves a row alone whose %s changed since the question, also before the screen shows it", async (_what, patch) => {
  edit(2, patch); const before = kept[0]; await answered(); expect(kept[0]).toBe(before); expect(chosen()).toEqual([null, wine]);
});
it("keeps a wine the person chose, and does not bring back one that a refused save took away", async () => {
  edit(2, { candidate: { ...deliveryCandidate, packageId: id(77) }, operationKey: id(78) }); edit(3, { candidate: deliveryCandidate, operationKey: id(79) }); edit(3, { candidate: null, operationKey: null });
  await answered(); expect(chosen()).toEqual([id(77), null]);
});
it("leaves the row in the entry form alone", async () => { active = id(2); await answered(); expect(chosen()).toEqual([null, wine]); });
it("still fills in the others when one row can't change any more", async () => { kept = [{ ...kept[0], status: "zero" }, kept[1]]; await answered(); expect(chosen()).toEqual([null, wine]); });
it("stops the request when the list goes away", async () => { expect(requests[0].aborted).toBe(false); await act(async () => root.unmount()); expect(requests[0].aborted).toBe(true); root = createRoot(document.createElement("div")); });
it("fills in a row that was edited before the question was asked again", async () => {
  await answered(); kept = kept.map((row) => editDeliveryRow(row, { candidate: null, operationKey: null })); await act(async () => shown.retry()); await answered(); expect(chosen()).toEqual([wine, wine]);
});
