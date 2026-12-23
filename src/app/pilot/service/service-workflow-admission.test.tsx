import { act, createElement, isValidElement, Suspense, useLayoutEffect, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { ServiceClient } from "./service-client";
import { VenuePlacesPanel } from "./venue-places-panel";
import { user, scope, id, bottle as sealed, workspace as places, createRequest, receipt as placeReceipt } from "@/domains/custody/venue-place.fixtures.test-helper";
import { readServiceForm, serviceFormKey } from "@/domains/custody/service-form";
import { readPhysicalJournal, physicalRecoveryKey } from "@/domains/custody/physical-recovery";
import { readVenuePlaceRecovery, venuePlaceRecoveryKey, venuePlaceSha256, emptyVenuePlaceDraft } from "@/domains/custody/venue-place-recovery";
import { canonicalPhysicalRequest, type PhysicalRequest } from "@/domains/custody/physical-request";
import { canonicalServicePayload, previewServiceCommand } from "@/domains/custody/physical-command";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { batchAnswer, moveRequest as batchMove } from "@/domains/custody/batch-move.test-helper";
import { keepPendingBatch, readPendingBatch } from "@/domains/custody/batch-move.recovery";
import { takeStockTurn } from "@/domains/custody/stock-turn";
import { installTestLocks } from "@/domains/custody/stock-turn.test-helper";
import * as admission from "@/domains/custody/workflow-admission";
const { send, commitBarrier, committedForm } = vi.hoisted(() => ({ send: vi.fn(), commitBarrier: { hold: null as null | { bottleId: string; promise: Promise<void>; entered: () => void } }, committedForm: { submit: null as null | ((event: { preventDefault: () => void }) => void) } }));
vi.mock("./bottle-action-panel", async importOriginal => {
  const actual = await importOriginal<typeof import("./bottle-action-panel")>();
  function submitHandler(node: ReactNode): ((event: { preventDefault: () => void }) => void) | null {
    if (Array.isArray(node)) return node.map(submitHandler).find(handler => handler !== null) ?? null;
    if (!isValidElement<{ children?: ReactNode; onSubmit?: (event: { preventDefault: () => void }) => void }>(node)) return null;
    return node.type === "form" && typeof node.props.onSubmit === "function" ? node.props.onSubmit : submitHandler(node.props.children);
  }
  return { ...actual, BottleActionPanel: (props: ComponentProps<typeof actual.BottleActionPanel>) => {
    useLayoutEffect(() => { if (props.label === "Bottle actions") committedForm.submit = submitHandler(props.children); }, [props.label, props.children]);
    const hold = commitBarrier.hold;
    if (hold && props.label === "Bottle actions" && props.bottleId === hold.bottleId) { hold.entered(); throw hold.promise; }
    return createElement(actual.BottleActionPanel, props);
  } };
});
vi.mock("./physical-client-api", async importOriginal => ({ ...await importOriginal<typeof import("./physical-client-api")>(), sendPhysicalRequest: send }));
vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotion(props: Record<string, unknown>) {
    const { children, initial: _i, layout: _l, layoutId: _id, layoutDependency: _d, animate: _a, transition: _t, whileTap: _w, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
const open = { ...sealed, status: "open" as const, remainingMl: 500 };
const other = { ...open, bottleId: id(999), lotId: id(998) };
const data: StockWorkspace = { actorUserId: user, scope, context: { businessName: "Business", venueName: "Venue" }, lots: [], bottles: [open, other].map(bottle => ({ bottle, custodyLocationId: id(12), locationLabel: "Bin", identity: { wineId: bottle.wineId, packageId: id(23), producerName: "Producer", wineName: "Wine", vintageKind: "non_vintage", vintageYear: null, volumeMl: 750 } })) };
const roots: Root[] = [];
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); send.mockReset(); commitBarrier.hold = null; committedForm.submit = null;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith("/api/pilot/places/batch")) return batchAnswer(String(init?.body));
    if (init?.method === "POST") throw new Error("Unexpected actual transport in pure UI test");
    return Response.json(url.startsWith("/api/pilot/places") ? places : data);
  }));
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function mount(node: ReactNode) { const container = document.createElement("section"); document.body.append(container); const root = createRoot(container); roots.push(root); await act(async () => root.render(node)); return container; }
const service = () => mount(<ServiceClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />);
function button(c: HTMLElement, label: string) { const b = [...c.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.trim() === label); if (!b) throw new Error("Missing controlled UI button: " + label); return b; }
function retainedClick(element: HTMLButtonElement) {
  const key = Object.keys(element).find(key => key.startsWith("__reactProps$"));
  const props: unknown = key ? Reflect.get(element, key) : null;
  if (!props || typeof props !== "object" || !("onClick" in props)) throw new Error("Missing committed React click handler");
  const callback: unknown = props.onClick;
  if (typeof callback !== "function") throw new Error("Committed React handler is not callable");
  return (event?: unknown) => callback(event);
}
async function click(c: HTMLElement, label: string) { await act(async () => button(c, label).click()); }
async function value(element: HTMLInputElement | HTMLSelectElement, text: string) { await act(async () => { Object.getOwnPropertyDescriptor(element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(element, text); element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); }); }
function quick(c: HTMLElement, bottleId: string, kind = "history") { const b = c.querySelector<HTMLButtonElement>(`[data-bottle-id="${bottleId}"] [data-bottle-action="${kind}"]`); if (!b) throw new Error(`Missing ${kind} for ${bottleId}`); return b; }
async function choose(c: HTMLElement, bottleId: string) { await act(async () => quick(c, bottleId).click()); }
async function selectPour(c: HTMLElement, target = open) { await act(async () => quick(c, target.bottleId, "pour").click()); await value(c.querySelector<HTMLInputElement>('form input[inputmode="numeric"]')!, "125"); }
async function placement() { const c = await mount(<VenuePlacesPanel actorUserId={user} scope={scope} selected={null} locked={false} onCommitted={() => {}} />); await click(c, "Places and moving bottles"); return c; }
async function create(c: HTMLElement) {
  await value(c.querySelector<HTMLSelectElement>('[aria-label="Parent place"]')!, id(11));
  await value(c.querySelector<HTMLInputElement>('[aria-label="Place name"]')!, "New room review");
  await act(async () => c.querySelector<HTMLInputElement>('[aria-label="I checked this place change"]')!.click());
}
function realReceipt(request: PhysicalRequest) {
  if (request.action !== "service") throw new Error("Service fixture required");
  return { version: 1, kind: "physical_service", ...scope, operationKey: request.operationKey, eventId: id(800), canonicalPayload: canonicalServicePayload(request.command), replayed: false, postState: previewServiceCommand(request.command, open, scope) };
}
describe("two visible clients and absent/delayed storage events", () => {
  it("holds recovery X at an actual React commit barrier; early selection Y cannot erase X", async () => {
    const saved = { version: 1, actorUserId: user, scope, selectedId: open.bottleId, forms: { [open.bottleId]: { bottle: open, action: "pour", amount: "125", reason: "", sameBottlePresent: false, preservationMethod: "none" } } };
    const key = serviceFormKey(user, scope), rawX = JSON.stringify(saved);
    localStorage.setItem(key, rawX);
    const entered = deferred<void>(), release = deferred<void>();
    commitBarrier.hold = { bottleId: open.bottleId, promise: release.promise, entered: () => entered.resolve() };
    const writes = vi.spyOn(localStorage, "setItem");
    const c = await mount(<Suspense fallback={<p>Controlled suspended commit</p>}><ServiceClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} /></Suspense>);
    await entered.promise;
    // startTransition has already executed and rendered X. Its commit is held by
    // Suspense; the previously committed empty editor and Y button are still live.
    expect(c.textContent).not.toContain("Controlled suspended commit");
    const staleY = retainedClick(quick(c, other.bottleId));
    await act(async () => staleY()); // Also bypass disabled DOM presentation.
    await choose(c, other.bottleId);
    expect(localStorage.getItem(key)).toBe(rawX);
    expect(writes.mock.calls.filter(([target]) => target === key)).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
    await act(async () => { commitBarrier.hold = null; release.resolve(); });
    await choose(c, other.bottleId);
    expect(readServiceForm(localStorage, user, scope)).toMatchObject({ selectedId: other.bottleId, forms: { [open.bottleId]: saved.forms[open.bottleId] } });
    expect(writes.mock.calls.filter(([target]) => target === key)).toHaveLength(1);
  });
  it("two committed UI handlers before the next commit cannot reuse the returned CAS token", async () => {
    const c = await service(); await selectPour(c);
    const chooseY = retainedClick(quick(c, other.bottleId));
    const clearX = retainedClick(button(c, "Cancel"));
    const key = serviceFormKey(user, scope), before = readServiceForm(localStorage, user, scope)!;
    const writes = vi.spyOn(localStorage, "setItem");
    await act(async () => { chooseY(); clearX(); chooseY(); });
    expect(writes.mock.calls.filter(([target]) => target === key)).toHaveLength(1);
    expect(readServiceForm(localStorage, user, scope)).toMatchObject({ selectedId: other.bottleId, forms: before.forms });
    const raw = localStorage.getItem(key);
    await act(async () => { clearX(); chooseY(); });
    expect(localStorage.getItem(key)).toBe(raw); expect(send).not.toHaveBeenCalled();
  });
  it.each(["selection", "edit", "clear"] as const)("independently preserves another window's Y against stale %s, without a storage event", async mode => {
    const a = await service(); await selectPour(a); const b = await service();
    const staleClear = retainedClick(button(a, "Cancel"));
    await selectPour(b, other); const key = serviceFormKey(user, scope), y = localStorage.getItem(key);
    if (mode === "selection") await choose(a, other.bottleId);
    else if (mode === "edit") await value(a.querySelector<HTMLInputElement>('form input[inputmode="numeric"]')!, "126");
    else await act(async () => staleClear());
    expect(localStorage.getItem(key)).toBe(y); expect(a.textContent).toContain("couldn’t save the entry");
    if (mode === "edit") expect(a.querySelector<HTMLInputElement>('form input[inputmode="numeric"]')!.value).toBe("126");
    await act(async () => staleClear());
    expect(localStorage.getItem(key)).toBe(y); expect(send).not.toHaveBeenCalled();
  });
  it("revokes old selection/submission handlers after an actual session remount, even when A returns unchanged", async () => {
    const c = await service(); await selectPour(c);
    const oldChoose = retainedClick(quick(c, other.bottleId));
    const oldSubmit = committedForm.submit;
    if (!oldSubmit) throw new Error("Missing layout-committed service submit handler");
    const key = serviceFormKey(user, scope), original = localStorage.getItem(key), writes = vi.spyOn(localStorage, "setItem");
    await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
    await act(async () => { oldChoose(); oldSubmit({ preventDefault() {} }); });
    expect(localStorage.getItem(key)).toBe(original); expect(writes.mock.calls.filter(([target]) => target === key)).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
    await choose(c, other.bottleId);
    expect(readServiceForm(localStorage, user, scope)).toMatchObject({ selectedId: other.bottleId, forms: { [open.bottleId]: { amount: "125" } } });
  });
  it.each(["form", "journal"] as const)("blocks placement after B retains service %s during hashing, keeping both original records", async mode => {
    const a = await placement(), b = await service(); await create(a);
    const original = crypto.subtle.digest.bind(crypto.subtle), entered = deferred<void>(), release = deferred<ArrayBuffer>(), checked = deferred<void>(); let calls = 0, finish!: () => Promise<void>;
    vi.spyOn(crypto.subtle, "digest").mockImplementation((algorithm, bytes) => {
      if (++calls !== 1) return original(algorithm, bytes);
      finish = async () => release.resolve(await original(algorithm, bytes)); entered.resolve(); return release.promise;
    });
    const actual = admission.assertWorkflowAdmissionCurrent;
    vi.spyOn(admission, "assertWorkflowAdmissionCurrent").mockImplementation((...args) => { try { return actual(...args); } finally { checked.resolve(); } });
    await click(a, "Add place"); await entered.promise;
    if (mode === "form") await selectPour(b, other); // B's form was absent from A's loaded stock.
    else {
      await selectPour(b); const saved = readServiceForm(localStorage, user, scope)!;
      const request = { version: 1, actorUserId: user, scope, operationKey: id(810), action: "materialize", command: { version: 1, lotId: id(811) } } as const;
      localStorage.setItem(physicalRecoveryKey(user, scope, "service"), JSON.stringify({ version: 1, request, canonicalRequest: canonicalPhysicalRequest(request), status: "uncertain" }));
      expect(saved.forms[open.bottleId].amount).toBe("125");
    }
    const serviceRaw = localStorage.getItem(serviceFormKey(user, scope)), journalRaw = localStorage.getItem(physicalRecoveryKey(user, scope, "service"));
    await act(async () => { await finish(); await checked.promise; });
    expect(readVenuePlaceRecovery(user, scope).journal?.status).toBe("uncertain");
    expect(a.textContent).toContain("nothing was sent just now. Your text is still here.");
    expect(localStorage.getItem(serviceFormKey(user, scope))).toBe(serviceRaw);
    expect(localStorage.getItem(physicalRecoveryKey(user, scope, "service"))).toBe(journalRaw);
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
  });
  it.each(["form", "journal"] as const)("blocks service at final transport after B retains placement %s while preparation is held", async mode => {
    const a = await service(), b = await placement(); await selectPour(a);
    const entered = deferred<void>(), release = deferred<void>(), checked = deferred<void>(); let posted = 0;
    send.mockImplementation(async (_request: PhysicalRequest, _count: unknown, beforeSend: () => boolean) => {
      entered.resolve(); await release.promise;
      try { if (beforeSend() !== true) return { kind: "blocked" }; posted++; return { kind: "uncertain" }; }
      catch { return { kind: "blocked" }; } finally { checked.resolve(); }
    });
    await click(a, "Record pour"); await entered.promise;
    await create(b);
    if (mode === "journal") localStorage.setItem(venuePlaceRecoveryKey(user, scope), JSON.stringify({ version: 1, actorUserId: user, scope, draft: { ...emptyVenuePlaceDraft(), name: "New room review" }, journal: { request: createRequest, requestSha256: await venuePlaceSha256(JSON.stringify(createRequest)), status: "uncertain" } }));
    const placementRaw = localStorage.getItem(venuePlaceRecoveryKey(user, scope)), serviceRaw = localStorage.getItem(physicalRecoveryKey(user, scope, "service"));
    await act(async () => { release.resolve(); await checked.promise; });
    expect(posted).toBe(0); expect(a.textContent).toContain("couldn’t keep track of the entry");
    expect(localStorage.getItem(venuePlaceRecoveryKey(user, scope))).toBe(placementRaw);
    expect(localStorage.getItem(physicalRecoveryKey(user, scope, "service"))).toBe(serviceRaw);
  });
  it("settles a dispatched valid ACK without deleting B's newer Y; stale explicit clear/edit also preserve Y", async () => {
    const a = await service(); await selectPour(a); const b = await service();
    const dispatched = deferred<void>(), ack = deferred<{ kind: "confirmed"; receipt: unknown }>();
    let captured!: PhysicalRequest;
    send.mockImplementation(async (request: PhysicalRequest, _count: unknown, beforeSend: () => boolean) => { expect(beforeSend()).toBe(true); captured = request; dispatched.resolve(); return ack.promise; });
    await click(a, "Record pour"); await dispatched.promise;
    await selectPour(b, other); const y = localStorage.getItem(serviceFormKey(user, scope));
    await act(async () => ack.resolve({ kind: "confirmed", receipt: realReceipt(captured) }));
    expect(a.textContent).toContain("Recorded."); expect(localStorage.getItem(serviceFormKey(user, scope))).toBe(y);
    expect(readPhysicalJournal(localStorage, user, scope, "service")).toMatchObject({ ok: true, journal: { status: "confirmed" } });
    await click(a, "Done"); expect(localStorage.getItem(serviceFormKey(user, scope))).toBe(y);
    expect(a.textContent).toContain("couldn’t save the entry");
    expect(readServiceForm(localStorage, user, scope)!.forms[other.bottleId].amount).toBe("125");
  });  it("settles a dispatched placement ACK after B saves a service form without discarding either", async () => {
    const a = await placement(), b = await service(); await create(a);
    const dispatched = deferred<void>(), ack = deferred<Response>(); let body = "";
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") { body = String(init.body); dispatched.resolve(); return ack.promise; }
      return Response.json(url.startsWith("/api/pilot/places") ? places : data);
    }));
    await click(a, "Add place"); await dispatched.promise;
    await selectPour(b, other); const y = localStorage.getItem(serviceFormKey(user, scope));
    const request = JSON.parse(body) as typeof createRequest;
    const response = Response.json({ actorUserId: user, scope, canonicalRequest: body, requestSha256: await venuePlaceSha256(body), receipt: placeReceipt(request) });
    await act(async () => ack.resolve(response));
    expect(a.textContent).toContain("Place change recorded"); expect(localStorage.getItem(serviceFormKey(user, scope))).toBe(y);
    expect(readVenuePlaceRecovery(user, scope).journal?.status).toBe("confirmed");
  });
  it("saves and clears a place change only while it has the turn, and keeps it until then", async () => {
    const locks = installTestLocks(); let turn: Awaited<ReturnType<typeof takeStockTurn>> | null = null; const journal = () => readVenuePlaceRecovery(user, scope).journal?.status;
    const stuck = async () => { turn = await takeStockTurn(user, scope); locks.giveUpAfter(5); }, over = () => { turn?.release(); turn = null; locks.giveUpAfter(null); };
    try {
      const a = await placement(); await create(a); let first = true;
      vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method !== "POST") return Response.json(url.startsWith("/api/pilot/places") ? places : data);
        const body = String(init.body); if (first) await stuck(); first = false;
        return Response.json({ actorUserId: user, scope, canonicalRequest: body, requestSha256: await venuePlaceSha256(body), receipt: placeReceipt(JSON.parse(body) as typeof createRequest) });
      }));
      await click(a, "Add place"); await vi.waitFor(() => expect(a.textContent).toContain("the answer couldn’t be saved here")); expect(journal()).toBe("uncertain");
      over(); await click(a, "Check and send the place change again"); await vi.waitFor(() => expect(journal()).toBe("confirmed"));
      await stuck(); await click(a, "Done"); await vi.waitFor(() => expect(a.textContent).toContain("so nothing was cleared")); expect(journal()).toBe("confirmed");
      over(); await click(a, "Done"); await vi.waitFor(() => expect(journal()).toBeUndefined()); expect(locks.held()).toEqual([]);
    } finally { over(); locks.remove(); }
  });
  it("saves a pour’s answer only while it has the turn, and keeps the entry until then", async () => {
    const locks = installTestLocks(); let turn: Awaited<ReturnType<typeof takeStockTurn>> | null = null; const status = () => { const read = readPhysicalJournal(localStorage, user, scope, "service"); return read.ok ? read.journal?.status : "unreadable"; };
    try {
      const a = await service(); await selectPour(a);
      send.mockImplementation(async (request: PhysicalRequest, _count: unknown, beforeSend: () => boolean) => { expect(beforeSend()).toBe(true); if (send.mock.calls.length === 1) { turn = await takeStockTurn(user, scope); locks.giveUpAfter(5); } return { kind: "confirmed", receipt: realReceipt(request) }; });
      await click(a, "Record pour"); await vi.waitFor(() => expect(a.textContent).toContain("the answer couldn’t be saved here")); expect(status()).toBe("uncertain");
      turn!.release(); locks.giveUpAfter(null); await click(a, "Check and send again"); await vi.waitFor(() => expect(status()).toBe("confirmed")); expect(locks.held()).toEqual([]);
    } finally { locks.remove(); }
  });
  it("never calls an entry edited in another tab recorded, even for the same bottle", async () => {
    let stock = data;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.startsWith("/api/pilot/places") ? places : stock)));
    const a = await service(); await selectPour(a); const b = await service();
    const dispatched = deferred<void>(), ack = deferred<{ kind: "confirmed"; receipt: unknown }>();
    let captured!: PhysicalRequest;
    send.mockImplementation(async (request: PhysicalRequest, _count: unknown, beforeSend: () => boolean) => { expect(beforeSend()).toBe(true); captured = request; dispatched.resolve(); return ack.promise; });
    await click(a, "Record pour"); await dispatched.promise;
    await value(b.querySelector<HTMLInputElement>('form input[inputmode="numeric"]')!, "75");
    const edited = localStorage.getItem(serviceFormKey(user, scope));
    const receipt = realReceipt(captured) as { postState: typeof open };
    stock = { ...data, bottles: data.bottles.map(row => row.bottle.bottleId === open.bottleId ? { ...row, bottle: receipt.postState } : row) };
    await act(async () => ack.resolve({ kind: "confirmed", receipt }));
    const reopened = await service();
    await vi.waitFor(() => expect(reopened.textContent).toContain("This bottle changed since you started this entry"));
    expect(reopened.textContent).not.toContain("Your last entry for this bottle is recorded");
    expect(reopened.querySelector<HTMLInputElement>('form input[inputmode="numeric"]')!.value).toBe("75");
    expect(localStorage.getItem(serviceFormKey(user, scope))).toBe(edited);
  });
  const closed = { ...sealed, bottleId: id(200) };
  const withSealed: StockWorkspace = { ...data, bottles: [...data.bottles, { ...data.bottles[0], bottle: closed }] };
  const answering = (stock: () => Response) => vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith("/api/pilot/places/batch")) return batchAnswer(String(init?.body));
    if (init?.method === "POST") throw new Error("Unexpected placement transport");
    return url.startsWith("/api/pilot/places") ? Response.json(places) : stock();
  }));
  it("holds only the sealed bottles an unanswered move may have moved, in two tabs that were already open", async () => {
    answering(() => Response.json(withSealed)); const locks = installTestLocks();
    try {
      const a = await service(), b = await service();
      await act(async () => quick(a, closed.bottleId, "open").click());
      keepPendingBatch(batchMove); // From tab B; A hasn't heard of it.
      await click(a, "Open this bottle");
      expect(send).not.toHaveBeenCalled(); expect(a.textContent).toContain("still has no answer");
      await act(async () => window.dispatchEvent(new StorageEvent("storage", { key: null })));
      expect(button(a, "Open this bottle").disabled).toBe(true);
      send.mockImplementation(async (_request: PhysicalRequest, _count: unknown, beforeSend: () => boolean) => { expect(beforeSend()).toBe(true); return { kind: "uncertain" }; });
      await click(a, "Cancel"); await selectPour(a); expect(button(a, "Record pour").disabled).toBe(false);
      await click(b, "Check again"); expect(readPendingBatch("move", user, scope)).toBeNull();
      await click(a, "Record pour"); await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1)); expect(locks.held()).toEqual([]);
    } finally { locks.remove(); }
  });
  it("moves no single bottle of a wine whose move has no answer, but still names a place", async () => {
    answering(() => Response.json(withSealed));
    const selected = withSealed.bottles[2], c = await mount(<VenuePlacesPanel actorUserId={user} scope={scope} selected={selected} locked={false} onCommitted={() => {}} />); await click(c, "Places and moving bottles");
    await value(c.querySelector<HTMLSelectElement>('[aria-label="Place action"]')!, "move"); await click(c, "Use this bottle");
    await value(c.querySelector<HTMLSelectElement>('[aria-label="Destination place"]')!, id(13)); await value(c.querySelector<HTMLInputElement>('[aria-label="Move reason"]')!, "For service");
    keepPendingBatch(batchMove);
    await act(async () => c.querySelector<HTMLInputElement>('[aria-label="I checked this place change"]')!.click());
    await click(c, "Move bottle"); await vi.waitFor(() => expect(c.textContent).toContain("still has no answer"));
    expect(readVenuePlaceRecovery(user, scope).journal).toBeNull(); expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
    await value(c.querySelector<HTMLSelectElement>('[aria-label="Place action"]')!, "create"); await create(c); await click(c, "Add place");
    await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1));
  });
  it("records nothing while access is being checked again", async () => {
    let hold = false; answering(() => hold ? new Response(null, { status: 503 }) : Response.json(withSealed));
    const c = await service(); await selectPour(c); hold = true;
    const press = committedForm.submit!;
    await act(async () => window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })));
    await act(async () => press({ preventDefault() {} }));
    expect(send).not.toHaveBeenCalled(); expect(readPhysicalJournal(localStorage, user, scope, "service")).toMatchObject({ ok: true, journal: null });
  });
  it("preserves its own completed form and receipt until an explicit exact-byte clear", async () => {
    const a = await service(); await selectPour(a);
    const formRaw = localStorage.getItem(serviceFormKey(user, scope));
    send.mockImplementation(async (request: PhysicalRequest, _count: unknown, beforeSend: () => boolean) => { expect(beforeSend()).toBe(true); return { kind: "confirmed", receipt: realReceipt(request) }; });
    await click(a, "Record pour");
    expect(a.textContent).toContain("Recorded."); expect(localStorage.getItem(serviceFormKey(user, scope))).toBe(formRaw);
    await click(a, "Done");
    expect(readServiceForm(localStorage, user, scope)!.forms).toEqual({});
    expect(readPhysicalJournal(localStorage, user, scope, "service")).toMatchObject({ ok: true, journal: { status: "confirmed" } });
  });

});
