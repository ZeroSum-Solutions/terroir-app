import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import type { StockLoad } from "./physical-client-api";
import { useServiceEditor } from "./use-service-editor";
import { serviceFormKey } from "@/domains/custody/service-form";
import { StockWorkspaceLoader } from "./stock-workspace";

const transport = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("./physical-client-api", () => ({ loadStock: transport.load }));
vi.mock("@/components/terroir-ui/press-button", () => ({ PressButton: ({ children, onClick }: { children: ReactNode; onClick: () => void }) => <button onClick={onClick}>{children}</button> }));
const identity = { wineId: bottle.wineId, packageId: id(16), producerName: "Producer", wineName: "Wine", vintageKind: "year" as const, vintageYear: 2021, volumeMl: 750 };
const workspace: StockWorkspace = { actorUserId: id(90), scope, context: { businessName: "A", venueName: "A" }, bottles: [{ bottle, custodyLocationId: id(15), locationLabel: "Bin A", identity }], lots: [] };
const selectionA = { businessId: scope.tenantId, venueId: scope.venueId };
const selectionB = { businessId: id(91), venueId: id(92) };
let root: Root; let container: HTMLDivElement;
function deferred() { let resolve!: (result: StockLoad) => void; const promise = new Promise<StockLoad>((done) => { resolve = done; }); return { promise, resolve }; }
function render(selection = selectionA) { return <StockWorkspaceLoader initialScope={selection}>{(data) => <button>Write {data.context.venueName}</button>}</StockWorkspaceLoader>; }
beforeEach(() => { (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; transport.load.mockReset(); container = document.createElement("div"); document.body.append(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; localStorage.clear(); vi.restoreAllMocks(); });
describe("stock workspace request provenance", () => {
  it("suppresses previous write controls immediately while a changed scope read is deferred", async () => {
    const next = deferred(); transport.load.mockResolvedValueOnce({ kind: "loaded", data: workspace }).mockReturnValueOnce(next.promise);
    await act(async () => root.render(render())); expect(container.textContent).toContain("Write A");
    await act(async () => root.render(render(selectionB)));
    expect(container.textContent).not.toContain("Write A"); expect(container.textContent).toContain("Loading stock");
    await act(async () => next.resolve({ kind: "loaded", data: { ...workspace, context: { businessName: "B", venueName: "B" }, scope: { ...scope, tenantId: selectionB.businessId, venueId: selectionB.venueId } } }));
    expect(container.textContent).toContain("Write B");
  });
  it("suppresses old actor controls during a session re-read and ignores its late earlier response", async () => {
    const old = deferred(); const next = deferred();
    transport.load.mockResolvedValueOnce({ kind: "loaded", data: workspace }).mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    await act(async () => root.render(render()));
    await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
    expect(container.textContent).not.toContain("Write A");
    await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
    await act(async () => next.resolve({ kind: "signed-out" }));
    expect(container.textContent).toContain("Sign in");
    await act(async () => old.resolve({ kind: "loaded", data: workspace }));
    expect(container.textContent).not.toContain("Write A"); expect(container.textContent).toContain("Sign in");
  });
});

describe("same-scope availability refresh", () => {
  function retained() { return <StockWorkspaceLoader initialScope={selectionA} preserveOnRefresh>{(data, refresh, readState) => <section><p>{data.context.venueName} {readState}</p><input aria-label="Retained form" defaultValue="125" /><button onClick={refresh}>Refresh observation</button></section>}</StockWorkspaceLoader>; }
  it("preserves the exact form node during same-scope refresh, success and network error", async () => {
    const next = deferred(); const error = deferred();
    transport.load.mockResolvedValueOnce({ kind: "loaded", data: workspace }).mockReturnValueOnce(next.promise).mockReturnValueOnce(error.promise);
    await act(async () => root.render(retained()));
    const input = container.querySelector("input")!; input.value = "77";
    await act(async () => container.querySelector("button")!.click());
    expect(container.querySelector("input")).toBe(input); expect(container.textContent).toContain("refreshing");
    await act(async () => next.resolve({ kind: "loaded", data: { ...workspace, bottles: [] } }));
    expect(container.querySelector("input")).toBe(input); expect(input.value).toBe("77");
    await act(async () => container.querySelector("button")!.click());
    await act(async () => error.resolve({ kind: "unavailable" }));
    expect(container.querySelector("input")).toBe(input); expect(container.textContent).toContain("stale");
  });
  it.each(["denied", "signed-out"] as const)("hides retained privileged rows when refresh returns %s", async (kind) => {
    const next = deferred(); transport.load.mockResolvedValueOnce({ kind: "loaded", data: workspace }).mockReturnValueOnce(next.promise);
    await act(async () => root.render(retained())); await act(async () => container.querySelector("button")!.click());
    await act(async () => next.resolve({ kind }));
    expect(container.querySelector("input")).toBeNull(); expect(container.textContent).not.toContain("stale");
  });
  it("drops retained form immediately on a session change, even when that read fails", async () => {
    const next = deferred(); transport.load.mockResolvedValueOnce({ kind: "loaded", data: workspace }).mockReturnValueOnce(next.promise);
    await act(async () => root.render(retained())); const input = container.querySelector("input");
    await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
    expect(container.querySelector("input")).toBeNull();
    await act(async () => next.resolve({ kind: "unavailable" }));
    expect(container.querySelector("input")).not.toBe(input); expect(container.querySelector("input")).toBeNull();
  });
  it("replaces the child if an ordinary read resolves to a different authenticated actor", async () => {
    const next = deferred(); transport.load.mockResolvedValueOnce({ kind: "loaded", data: workspace }).mockReturnValueOnce(next.promise);
    await act(async () => root.render(retained())); const input = container.querySelector("input")!; input.value = "77";
    await act(async () => container.querySelector("button")!.click());
    await act(async () => next.resolve({ kind: "loaded", data: { ...workspace, actorUserId: id(99), scope: { ...scope, actorId: id(98) } } }));
    expect(container.querySelector("input")).not.toBe(input); expect(container.querySelector("input")!.value).toBe("125");
  });
});

it("requires a new authorized read on A -> B -> A and ignores the departed scope's late response", async () => {
  const departed = deferred(); const returned = deferred();
  transport.load.mockResolvedValueOnce({ kind: "loaded", data: workspace }).mockReturnValueOnce(departed.promise).mockReturnValueOnce(returned.promise);
  const view = (selection: typeof selectionA) => <StockWorkspaceLoader initialScope={selection} preserveOnRefresh>{data => <p>Private {data.context.venueName}</p>}</StockWorkspaceLoader>;
  await act(async () => root.render(view(selectionA))); expect(container.textContent).toContain("Private A");
  await act(async () => root.render(view(selectionB))); expect(container.textContent).not.toContain("Private A");
  await act(async () => root.render(view(selectionA))); expect(container.textContent).not.toContain("Private A");
  await act(async () => departed.resolve({ kind: "loaded", data: { ...workspace, context: { businessName: "B", venueName: "B" }, scope: { ...scope, tenantId: selectionB.businessId, venueId: selectionB.venueId } } }));
  expect(container.textContent).not.toContain("Private B"); expect(container.textContent).not.toContain("Private A");
  await act(async () => returned.resolve({ kind: "denied" })); expect(container.textContent).toContain("doesn’t have access to this venue");
});


describe("visibility access checks preserve unsaved editor memory", () => {
  let editor: ReturnType<typeof useServiceEditor>;
  function Editor({ data }: { data: StockWorkspace }) {
    editor = useServiceEditor(data.actorUserId, data.scope);
    return <input aria-label="Unsaved bottle note" value={editor.form.forms[bottle.bottleId]?.reason ?? ""} readOnly />;
  }
  function view() { return <StockWorkspaceLoader initialScope={selectionA} preserveOnRefresh>{data => <Editor data={data} />}</StockWorkspaceLoader>; }
  const visible = () => window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } }));
  it("keeps quota-failed text and its exact node hidden/inert across an error, then reveals only after the same identity succeeds", async () => {
    const next = deferred(), retry = deferred();
    transport.load.mockResolvedValueOnce({ kind: "loaded", data: workspace }).mockReturnValueOnce(next.promise).mockReturnValueOnce(retry.promise);
    await act(async () => root.render(view()));
    const before = editor!;
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    await act(async () => { expect(before.save({ ...before.form, forms: { [bottle.bottleId]: { bottle, action: "pour", amount: "125", reason: "latest unsaved note", sameBottlePresent: false, preservationMethod: "none" } } })).toBe("unsaved"); });
    const node = container.querySelector("input")!;
    expect(node.value).toBe("latest unsaved note"); expect(editor!.editor.status).toBe("unsaved");
    await act(async () => { visible(); expect(before.save(before.form)).toBe("blocked"); });
    expect(container.querySelector("input")).toBe(node); expect(node.closest("[hidden][inert][aria-hidden='true']")).not.toBeNull();
    await act(async () => next.resolve({ kind: "unavailable" }));
    expect(node.closest("[hidden][inert]")).not.toBeNull(); expect(node.value).toBe("latest unsaved note");
    await act(async () => container.querySelector("button")!.click());
    await act(async () => retry.resolve({ kind: "loaded", data: { ...workspace, scope: { ...scope } } }));
    expect(container.querySelector("input")).toBe(node); expect(node.closest("[hidden]")).toBeNull();
    expect(node.value).toBe("latest unsaved note"); expect(editor!.editor.status).toBe("unsaved");
    expect(before.current()).toBe(false); expect(before.save(before.form)).toBe("blocked"); expect(write).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(serviceFormKey(workspace.actorUserId, scope))).toBeNull();
  });
  it("permanently revokes a pre-check writable save handler even after the same actor resumes", async () => {
    const next = deferred(); transport.load.mockResolvedValueOnce({ kind: "loaded", data: workspace }).mockReturnValueOnce(next.promise);
    await act(async () => root.render(view())); const before = editor!; const write = vi.spyOn(Storage.prototype, "setItem");
    await act(async () => { visible(); expect(before.current()).toBe(false); expect(before.save(before.form)).toBe("blocked"); });
    await act(async () => next.resolve({ kind: "loaded", data: workspace }));
    expect(editor!.current()).toBe(true); expect(before.current()).toBe(false); expect(before.save(before.form)).toBe("blocked"); expect(write).not.toHaveBeenCalled();
  });
  it.each(["denied", "signed-out", "changed-actor"] as const)("purges the retained node after %s", async kind => {
    const next = deferred(); transport.load.mockResolvedValueOnce({ kind: "loaded", data: workspace }).mockReturnValueOnce(next.promise);
    await act(async () => root.render(view())); const node = container.querySelector("input")!; const before = editor!;
    await act(async () => visible());
    await act(async () => next.resolve(kind === "changed-actor" ? { kind: "loaded", data: { ...workspace, actorUserId: id(99) } } : { kind }));
    expect(container.querySelector("input")).not.toBe(node); expect(before.current()).toBe(false);
  });
});
