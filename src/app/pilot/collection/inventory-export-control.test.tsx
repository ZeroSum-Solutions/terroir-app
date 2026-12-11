import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InventoryExportControl } from "./inventory-export-control";
import type { CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { inventorySnapshot } from "./inventory-export";
import { createWorkspaceAccess, WorkspaceAccessContext } from "../service/workspace-access";
vi.mock("motion/react", () => ({ motion: { button: (props: Record<string, unknown>) => {
  const { children, whileTap: _tap, transition: _transition, ...dom } = props; return createElement("button", dom, children as ReactNode);
} } }));
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const data: CollectionWorkspace = { actorUserId: id(1), scope: { actorId: id(2), tenantId: id(3) }, tenantName: "Private", bottles: [], locations: [], identities: [], photos: [] };
const roots: Root[] = [];
const createUrl = vi.fn(() => "blob:private-export"), revokeUrl = vi.fn();
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  const NativeURL = URL; vi.stubGlobal("URL", Object.assign(class extends NativeURL {}, { createObjectURL: createUrl, revokeObjectURL: revokeUrl }));
  createUrl.mockClear(); revokeUrl.mockClear();
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function mount() { const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root); await act(async () => root.render(<InventoryExportControl data={data}/>)); return container; }
describe("explicit inventory download", () => {
  it("only fetches on the user's click, validates fresh context, downloads a dated file and revokes its URL", async () => {
    const transport = vi.fn().mockResolvedValue(Response.json(inventorySnapshot(data, "2026-10-13T12:00:00.000Z"))); vi.stubGlobal("fetch", transport);
    const clicked: string[] = []; vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { clicked.push(this.download); });
    const container = await mount(); expect(transport).not.toHaveBeenCalled();
    await act(async () => container.querySelector("button")!.click());
    expect(transport).toHaveBeenCalledWith(`/api/pilot/collection/export?tenantId=${id(3)}`, expect.objectContaining({ cache: "no-store", credentials: "same-origin" }));
    expect(clicked).toEqual(["terroir-inventory-2026-10-13T12-00-00.000Z.csv"]);
    expect(createUrl).toHaveBeenCalledTimes(1); expect(revokeUrl).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Download started"); expect(container.textContent).toContain("Check your downloads");
    await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
    expect(revokeUrl).toHaveBeenCalledWith("blob:private-export");
    expect(container.textContent).toContain("whole collection again"); expect(container.textContent).toContain("not a recovery backup");
  });
  it("clears busy when a refresh invalidates access while the export is in flight", async () => {
    let release!: (response: Response) => void; vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { release = resolve; })));
    const access = createWorkspaceAccess({}); access.grant(true);
    const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root);
    await act(async () => root.render(<WorkspaceAccessContext.Provider value={{ access, generation: access.generation, allowed: true }}><InventoryExportControl data={data}/></WorkspaceAccessContext.Provider>));
    const button = container.querySelector("button")!;
    await act(async () => button.click()); expect(button.getAttribute("aria-busy")).toBe("true");
    access.invalidate();
    await act(async () => release(Response.json(inventorySnapshot(data, "2026-10-13T12:00:00.000Z"))));
    expect(createUrl).not.toHaveBeenCalled(); expect(button.getAttribute("aria-busy")).not.toBe("true");
  });
  it.each([401, 403])("never downloads a denied response %i", async status => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ message: "denied" }, { status })));
    const container = await mount(); await act(async () => container.querySelector("button")!.click());
    expect(createUrl).not.toHaveBeenCalled(); expect(container.textContent).toContain("could not be authorized");
  });
  it("refuses a response for another account even if the collection ID stayed the same", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ...inventorySnapshot(data, "2026-10-13T12:00:00.000Z"), actorUserId: id(99) })));
    const container = await mount(); await act(async () => container.querySelector("button")!.click()); expect(createUrl).not.toHaveBeenCalled();
  });
  it("cancels a late export on session change before making a downloadable blob", async () => {
    let resolve!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(new Promise<Response>(done => { resolve = done; })));
    const container = await mount(); await act(async () => container.querySelector("button")!.click());
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); resolve(Response.json(inventorySnapshot(data, "2026-10-13T12:00:00.000Z"))); });
    expect(createUrl).not.toHaveBeenCalled();
    expect(container.querySelector<HTMLButtonElement>("button")!.disabled).toBe(false);
  });
  it("keeps the URL valid for an asynchronous download, then cleans it after its bounded minute", async () => {
    vi.useFakeTimers(); vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(inventorySnapshot(data, "2026-10-13T12:00:00.000Z"))));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const container = await mount(); await act(async () => container.querySelector("button")!.click());
    await act(async () => vi.advanceTimersByTime(59_999)); expect(revokeUrl).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1)); expect(revokeUrl).toHaveBeenCalledTimes(1);
  });
  it("releases all download leases on unmount", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(inventorySnapshot(data, "2026-10-13T12:00:00.000Z"))));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const container = await mount(); await act(async () => container.querySelector("button")!.click());
    expect(revokeUrl).not.toHaveBeenCalled();
    const root = roots.pop()!; await act(async () => root.unmount()); expect(revokeUrl).toHaveBeenCalledWith("blob:private-export");
  });
});
