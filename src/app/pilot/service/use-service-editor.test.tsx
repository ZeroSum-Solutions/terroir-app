import { act, createElement, Suspense, startTransition, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useServiceEditor } from "./use-service-editor";
import { user, scope, id, bottle } from "@/domains/custody/venue-place.fixtures.test-helper";
import * as forms from "@/domains/custody/service-form";
import type { CustodyScope } from "@/domains/custody/contract";

type Controller = ReturnType<typeof useServiceEditor>;
function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
let current: Controller, hold: ReturnType<typeof deferred> | null, entered: ReturnType<typeof deferred>, root: Root;
const a = { version: 1 as const, actorUserId: user, scope, selectedId: bottle.bottleId, forms: { [bottle.bottleId]: { bottle, action: "open" as const, amount: "", reason: "", sameBottlePresent: false, preservationMethod: "none" as const } } };
function Gate({ editor }: { editor: Controller }) { if (hold && editor.form.selectedId === bottle.bottleId) { entered.resolve(); throw hold.promise; } return null; }
function Probe({ context = scope }: { context?: CustodyScope }) {
  const editor = useServiceEditor(user, context);
  useLayoutEffect(() => { current = editor; });
  return createElement(Gate, { editor });
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); hold = null; entered = deferred();
  const container = document.createElement("section"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { hold = null; await act(async () => root.unmount()); document.body.innerHTML = ""; localStorage.clear(); vi.restoreAllMocks(); });
async function render(context = scope) { await act(async () => root.render(<Suspense fallback={<p>Held editor commit</p>}><Probe context={context} /></Suspense>)); }
describe("committed service editor capability", () => {
  it("revokes obsolete A→B→A handlers while recovery commits are held, then enables only matching committed A", async () => {
    const key = forms.serviceFormKey(user, scope), raw = JSON.stringify(a); localStorage.setItem(key, raw);
    hold = deferred(); await render(); await entered.promise;
    const initialA = current; expect(initialA.current()).toBe(false); expect(initialA.getServiceWork()).toEqual({ form: null, failedSave: true });
    const b = { ...scope, venueId: id(900) };
    await act(async () => startTransition(() => root.render(<Suspense fallback={<p>Held editor commit</p>}><Probe context={b} /></Suspense>)));
    const committedB = current; expect(committedB.current()).toBe(true);
    await act(async () => startTransition(() => root.render(<Suspense fallback={<p>Held editor commit</p>}><Probe context={scope} /></Suspense>)));
    expect(current.current()).toBe(false);
    expect(initialA.save({ ...a, forms: {} })).toBe("blocked");
    expect(committedB.save({ ...committedB.form, selectedId: id(901) })).toBe("blocked");
    expect(localStorage.getItem(key)).toBe(raw); expect(localStorage.getItem(forms.serviceFormKey(user, b))).toBeNull();
    const release = hold; await act(async () => { hold = null; release?.resolve(); });
    expect(current.current()).toBe(true); expect(current.form).toEqual(a);
    expect(initialA.save({ ...a, forms: {} })).toBe("blocked"); expect(committedB.current()).toBe(false);
  });
  it("consumes each returned minted token once, blocks a second old-render handler, and never rereads/adopts recovery", async () => {
    localStorage.setItem(forms.serviceFormKey(user, scope), JSON.stringify(a));
    const reads = vi.spyOn(forms, "readServiceFormSnapshot"); await render();
    const old = current, original = old.editor.snapshot; expect(old.current()).toBe(true);
    const next = { ...a, selectedId: id(902) };
    await act(async () => {
      expect(old.save(next)).toBe("saved"); expect(old.current()).toBe(false); expect(old.getServiceWork().failedSave).toBe(true);
      expect(old.save({ ...a, forms: {} })).toBe("blocked");
    });
    expect(current.current()).toBe(true); expect(current.editor.snapshot).not.toBe(original); expect(current.form).toEqual(next);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(current.editor.snapshot?.raw).toBe(localStorage.getItem(forms.serviceFormKey(user, scope)));
    const committed = current; await act(async () => { expect(committed.save(a)).toBe("saved"); });
    expect(reads).toHaveBeenCalledTimes(1); expect(current.form).toEqual(a);
  });
  it("retains failed entered text in unsaved memory while rejecting every send/work permission", async () => {
    localStorage.setItem(forms.serviceFormKey(user, scope), JSON.stringify(a)); await render();
    const stale = current, y = JSON.stringify({ ...a, selectedId: id(903) }); localStorage.setItem(forms.serviceFormKey(user, scope), y);
    const entered = { ...a, forms: { ...a.forms, [bottle.bottleId]: { ...a.forms[bottle.bottleId], reason: "New entered text" } } };
    await act(async () => { expect(stale.save(entered)).toBe("unsaved"); });
    expect(current.form.forms[bottle.bottleId].reason).toBe("New entered text"); expect(current.editor.status).toBe("unsaved");
    expect(current.current()).toBe(false); expect(current.getServiceWork()).toEqual({ form: null, failedSave: true });
    expect(current.save(a)).toBe("blocked"); expect(localStorage.getItem(forms.serviceFormKey(user, scope))).toBe(y);
  });
  it("recovers from unsaved storage error via retry() without losing unsaved edits, while preserving CAS conflicts until reload()", async () => {
    const key = forms.serviceFormKey(user, scope);
    localStorage.setItem(key, JSON.stringify(a));
    await render();
    const setItem = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
    const entered = { ...a, forms: { ...a.forms, [bottle.bottleId]: { ...a.forms[bottle.bottleId], reason: "Unsaved pour note" } } };
    await act(async () => { expect(current.save(entered)).toBe("unsaved"); });
    expect(current.ready).toBe(false);
    expect(current.editor.status).toBe("unsaved");

    // Once storage recovers and no other tab modified it, retry() saves the unsaved form.
    setItem.mockRestore();
    await act(async () => { expect(current.retry()).toBe("saved"); });
    expect(current.ready).toBe(true);
    expect(current.current()).toBe(true);
    expect(current.form.forms[bottle.bottleId].reason).toBe("Unsaved pour note");
    expect(forms.readServiceForm(localStorage, user, scope)?.forms[bottle.bottleId].reason).toBe("Unsaved pour note");

    // On CAS conflict from another tab, retry() stays unsaved and preserves the other tab's record, while reload() recovers.
    const y = JSON.stringify({ ...a, selectedId: id(904) });
    localStorage.setItem(key, y);
    const conflictEdit = { ...current.form, forms: { ...current.form.forms, [bottle.bottleId]: { ...current.form.forms[bottle.bottleId], reason: "Stale edit" } } };
    await act(async () => { expect(current.save(conflictEdit)).toBe("unsaved"); });
    await act(async () => { expect(current.retry()).toBe("unsaved"); });
    expect(localStorage.getItem(key)).toBe(y);
    expect(current.ready).toBe(false);
    await act(async () => { expect(current.reload()).toBe("ready"); });
    expect(current.ready).toBe(true);
    expect(current.current()).toBe(true);
    expect(current.form.selectedId).toBe(id(904));
  });
  it("keeps the shown entry recoverable when another window saves while the last request can't be read", async () => {
    const key = forms.serviceFormKey(user, scope), theirs = JSON.stringify({ ...a, selectedId: id(905) });
    localStorage.setItem(key, JSON.stringify(a)); await render();
    localStorage.setItem(key, theirs);
    const real = localStorage.getItem.bind(localStorage);
    vi.spyOn(localStorage, "getItem").mockImplementation(name => { if (name !== key) throw new Error("blocked"); return real(name); });
    await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key })); });
    expect(current.editor.conflict).toBe(true); expect(current.form).toEqual(a); expect(current.recoveryNotice).toContain("another window");
    await act(async () => { expect(current.reload()).toBe("ready"); }); expect(current.form.selectedId).toBe(id(905));
  });
  it("recovers from initial unavailable storage via retry()", async () => {
    const getItem = vi.spyOn(localStorage, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    await render();
    expect(current.ready).toBe(false);
    expect(current.editor.status).toBe("unavailable");
    expect(current.recoveryNotice).toContain("couldn’t be read");

    getItem.mockRestore();
    await act(async () => { expect(current.retry()).toBe("saved"); });
    expect(current.ready).toBe(true);
    expect(current.current()).toBe(true);
    expect(current.recoveryNotice).toBe("");
  });
});
