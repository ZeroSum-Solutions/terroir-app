import { act, useEffect, type FormEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useReceiving } from "./use-receiving";
import { deliveryCandidate, deliveryId as id, deliveryScope } from "@/domains/pilot/receiving/delivery.fixtures.test-helper";
import { receiptSubmissionSchema, scopeStorageKey } from "@/domains/pilot/receiving/review-draft";
import { DeliveryRowReview } from "./delivery-row-review";
import { CsvReview } from "./csv-review";
vi.mock("./receive-access-api", async (original) => ({ ...await original<typeof import("./receive-access-api")>(), loadReceiveAccess: async () => ({ canReceive: true, canCorrect: true }) }));
vi.mock("./cost-api", async original => ({ ...await original<typeof import("./cost-api")>(), loadCostPermission: async () => false }));
const scope = { ...deliveryScope, businessName: "Business", venueName: "Venue", role: "staff" };
const event = { preventDefault() {} } as FormEvent<HTMLFormElement>;
const csv = "product,planned,arrived,accepted,excluded,disposition,note,source_ref\nSame label,6,5,4,1,damage,one broken and one missing,INV-1\nSame label,2,2,0,2,excluded,rejected delivery,INV-2\nSame label,1,1,1,0,substitution,approved alternative supplied,INV-3";
let state: ReturnType<typeof useReceiving>, root: Root | null, host: HTMLDivElement, actor: string, lost: boolean, wrongAck: boolean, denied: boolean;
let bodies: Record<string, unknown>[];
function Harness() { const value = useReceiving(scope); useEffect(() => { state = value; }); return <><CsvReview delivery={value.delivery} locked={value.busy || value.recoveryBlocked} onClear={value.receiveAnother} /><DeliveryRowReview delivery={value.delivery} disabled={value.busy || Boolean(value.pending)} /><output>{value.notice}</output></>; }
async function mount() { host = document.createElement("div"); document.body.append(host); root = createRoot(host); await act(async () => root!.render(<Harness />)); }
async function fetcher(raw: string | URL | Request, init?: RequestInit) {
  const url = String(raw), current = { ...scope, actorUserId: actor };
  if (url.includes("/lookup")) {
    if (denied) return Response.json({ message: "Denied" }, { status: 403 });
    const alternative = url.includes("Alternate"); return Response.json({ scope: current, result: { kind: "exact", confirmable: true, candidate: alternative ? { ...deliveryCandidate, packageId: id(90), approvalId: id(91), volumeMl: 1500 } : deliveryCandidate } });
  }
  if (init?.method === "POST") {
    const body = JSON.parse(String(init.body)); bodies.push(body);
    if (lost) { lost = false; throw new Error("Lost ack"); }
    return Response.json({ scope: current, status: "committed", canonicalSubmission: JSON.stringify(receiptSubmissionSchema.parse({ ...body, ...(wrongAck ? { packageCount: Number(body.packageCount) + 1 } : {}) })),
      receipt: { operationKey: body.operationKey, receiptId: body.sourceRef === "INV-3" ? id(94) : id(93), committedAt: "2026-10-15T00:00:00Z" }, balance: null });
  }
  return Response.json({ scope: current });
}
async function choose(index: number, alternative = false) {
  await act(async () => state.delivery.select(state.delivery.draft!.rows[index].id));
  if (alternative) await act(async () => state.setQuery("Alternate"));
  await act(async () => state.search(event));
  await act(async () => state.delivery.confirm());
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); sessionStorage.clear(); actor = scope.actorUserId; lost = false; wrongAck = false; denied = false; bodies = [];
  let key = 200; vi.stubGlobal("crypto", { randomUUID: () => id(key++) }); vi.stubGlobal("fetch", vi.fn(fetcher));
});
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.restoreAllMocks(); });
describe("C9 actual receiving hook with synthetic HTTP", () => {
  it("records only accepted partial/substituted quantities and retains zero plus duplicate-label rows", async () => {
    await mount(); await act(async () => state.delivery.importText(csv));
    expect(state.delivery.draft!.rows).toHaveLength(3); expect(state.delivery.draft!.rows[0].candidate).toBeNull();
    await choose(0); await act(async () => state.confirm(event)); expect(bodies[0]).toMatchObject({ packageCount: 4, packageId: deliveryCandidate.packageId, sourceRef: "INV-1" });
    await choose(1); await act(async () => state.confirm(event)); expect(bodies).toHaveLength(1); expect(state.delivery.draft!.rows[1].status).toBe("zero");
    expect({ query: state.query, count: state.packageCount, ref: state.sourceRef }).toEqual({ query: "", count: "1", ref: "" });
    await choose(2, true); await act(async () => state.confirm(event)); expect(bodies[1]).toMatchObject({ packageCount: 1, packageId: id(90), packageVolumeMl: 1500, sourceRef: "INV-3" });
    expect(state.delivery.draft!.rows.map(row => row.status)).toEqual(["recorded", "zero", "recorded"]);
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Paste a delivery list")?.click());
    expect(host.textContent).toContain("None accepted. Nothing was added to stock.");
    const saved = localStorage.getItem(scopeStorageKey(deliveryScope, "delivery"))!; expect(saved).not.toMatch(/cost|currency|hash|privateRecord/);
  });
  it("reloads exact interrupted work, blocks accepted edits and refuses changed acknowledgements", async () => {
    await mount(); await act(async () => state.delivery.importText(csv)); await choose(0); lost = true; await act(async () => state.confirm(event));
    const exact = bodies[0]; expect(state.pending?.submission.packageCount).toBe(4);
    await act(async () => state.setPackageCount("5")); expect(state.packageCount).toBe("4"); expect(state.delivery.row!.accepted).toBe("4");
    await act(async () => root!.unmount()); root = null; await mount(); expect(state.pending?.submission).toEqual(exact); expect(state.delivery.row!.note).toBe("one broken and one missing");
    wrongAck = true; await act(async () => state.confirm(event)); expect(state.pending).not.toBeNull(); expect(state.delivery.row!.status).toBe("prepared");
    wrongAck = false; await act(async () => state.confirm(event)); expect(bodies).toEqual([exact, exact, exact]); expect(state.delivery.draft!.rows[0].receipt?.receiptId).toBe(id(93));
  });
  it("invalidates confirmation on changed quantities/reason and never sends unresolved substitutions", async () => {
    await mount(); await act(async () => state.delivery.importText(csv)); await choose(2, true); expect(state.delivery.row!.confirmedRevision).toBe(state.delivery.row!.revision);
    await act(async () => state.delivery.edit({ note: "Different substitution reason" })); expect(state.delivery.row!.confirmedRevision).toBeNull();
    await act(async () => state.confirm(event)); expect(bodies).toEqual([]);
    await act(async () => state.setQuery("Another unreviewed replacement")); expect(state.delivery.row!.candidate).toBeNull();
    await act(async () => state.delivery.confirm()); await act(async () => state.confirm(event)); expect(bodies).toEqual([]);
  });
  it("asks for a row, not for storage, when a wine is found before a row of the list is chosen", async () => {
    await mount(); await act(async () => state.delivery.importText(csv)); await act(async () => state.setQuery("Wine")); await act(async () => state.search(event));
    expect(state.notice).toBe("Choose this wine’s row in the delivery list first, or clear the list."); expect(bodies).toEqual([]);
    expect({ blocked: state.recoveryBlocked, attempt: state.attempt }).toEqual({ blocked: false, attempt: null });
    const choices = [...host.querySelectorAll<HTMLButtonElement>("button")].filter(button => /^Match row|^Clear this list/.test(button.textContent ?? ""));
    expect(choices.every(button => !button.disabled)).toBe(true);
    await choose(0); expect(state.attempt).not.toBeNull(); expect(state.recoveryBlocked).toBe(false);
  });
  it("hides previous account review on denial/switch and leaves retained exact scope untouched", async () => {
    await mount(); await act(async () => state.delivery.importText(csv)); await choose(0); denied = true;
    await act(async () => state.search(event)); expect(state.context.kind).toBe("denied"); expect(state.delivery.draft).toBeNull(); expect(bodies).toEqual([]);
    denied = false; actor = id(99); await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
    expect(state.delivery.draft?.rows).toEqual([]); expect(localStorage.getItem(scopeStorageKey(deliveryScope, "delivery"))).toContain("one broken and one missing");
  });
  it("does not bring a finished receipt back as unfinished when the browser couldn't clear its entry", async () => {
    await mount(); await act(async () => state.delivery.importText(csv)); await choose(0);
    const storage = localStorage, originalSet = storage.setItem.bind(storage), draftKey = scopeStorageKey(deliveryScope, "draft"); let failDraft = false;
    vi.spyOn(storage, "setItem").mockImplementation((key, value) => { if (failDraft && key === draftKey) throw new Error("full"); originalSet(key, value); });
    expect(storage.getItem(draftKey)).toContain("INV-1"); failDraft = true;
    await act(async () => state.confirm(event)); expect(state.recorded).not.toBeNull(); expect(state.recoveryBlocked).toBe(true); expect(state.notice).toContain("The receipt is in stock");
    failDraft = false; await act(async () => root!.unmount()); root = null; await mount();
    expect({ attempt: state.attempt, query: state.query, count: state.packageCount, ref: state.sourceRef, notice: state.notice, blocked: state.recoveryBlocked })
      .toEqual({ attempt: null, query: "", count: "1", ref: "", notice: "", blocked: false });
    expect(storage.getItem(draftKey)).not.toContain("INV-1"); expect(bodies).toHaveLength(1);
  });
  it("retains pending recovery if the row acknowledgement cannot be durably saved", async () => {
    await mount(); await act(async () => state.delivery.importText(csv)); await choose(0);
    const original = vi.mocked(fetch); const storage = localStorage; let failDelivery = false;
    const originalSet = storage.setItem.bind(storage);
    vi.spyOn(storage, "setItem").mockImplementation((key, value) => { if (failDelivery && key.includes(":delivery:")) throw new Error("full"); originalSet(key, value); });
    original.mockImplementation(async (raw, init) => {
      const result = await fetcher(raw, init);
      if (init?.method === "POST") failDelivery = true;
      return result;
    });
    await act(async () => state.confirm(event)); expect(bodies).toHaveLength(1); expect(state.pending).not.toBeNull(); expect(state.recoveryBlocked).toBe(true);
    failDelivery = false; original.mockImplementation(fetcher); await act(async () => root!.unmount()); root = null; await mount();
    expect({ blocked: state.recoveryBlocked, notice: state.notice, deliveryNotice: state.delivery.notice, context: state.context.kind }).toEqual({ blocked: false, notice: "Your unfinished receipt is back.", deliveryNotice: "", context: "ready" });
    await act(async () => state.confirm(event)); expect(bodies[1]).toEqual(bodies[0]); expect(state.pending).toBeNull();
  });
});
