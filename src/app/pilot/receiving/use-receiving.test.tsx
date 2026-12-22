import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Receiving is granted here; the access gate has its own tests.
vi.mock("./receive-access-api", async (original) => ({ ...await original<typeof import("./receive-access-api")>(), loadReceiveAccess: async () => ({ canReceive: true, canCorrect: true }) }));
// Legacy no-cost interactions: the new separately tested cost capability is absent.
vi.mock("./cost-api", async (original) => ({ ...await original<typeof import("./cost-api")>(), loadCostPermission: async () => false }));
import { installPilotSessionBridge } from "@/lib/pilot/navigation-events";
import { saveDeliveryDraftAgainst, readDeliveryDraftSnapshot } from "@/domains/pilot/receiving/delivery-storage";
import { confirmDeliveryRow, editDeliveryRow, newDeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { preparePendingReceipt } from "./pending-receipt";
import { useReceiving } from "./use-receiving";

const scopeA = { actorUserId: "10000000-0000-4000-8000-000000000001", businessId: "10000000-0000-0000-0000-000000000002", venueId: "20000000-0000-0000-0000-000000000001", businessName: "Business", venueName: "A", role: "staff" };
const scopeB = { ...scopeA, venueId: "20000000-0000-0000-0000-000000000002", venueName: "B" };
const candidate = { approvalId: "30000000-0000-0000-0000-000000000001", packageId: "40000000-0000-0000-0000-000000000001", producerName: "Synthetic", wineName: "Wine", vintageKind: "unknown", vintageYear: null, packageKind: "bottle", volumeMl: 750, countryCode: null, canonicalIdentity: "synthetic wine" };
const respond = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
function deferred() {
  let resolve: (response: Response) => void = () => {};
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}
function Harness({ selection }: { selection: { businessId: string; venueId: string } }) {
  const receiving = useReceiving(selection);
  return <form onSubmit={receiving.search}>
    <input value={receiving.query} onChange={(event) => receiving.setQuery(event.target.value)} />
    <button type="submit">Search</button><button type="button" data-select-b onClick={() => void receiving.selectContext(scopeB)}>Select B</button>
    <output data-context>{receiving.context.kind === "ready" ? receiving.context.scope.venueName : receiving.context.kind}</output>
    <output data-busy>{String(receiving.busy)}</output>
    <output data-attempt>{receiving.attempt?.candidate.wineName ?? "none"}</output>
  </form>;
}
let root: Root;
const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
let previous: boolean | undefined;
beforeEach(() => { sessionStorage.clear(); localStorage.clear(); previous = actEnvironment.IS_REACT_ACT_ENVIRONMENT; actEnvironment.IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(async () => { await act(async () => root?.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); actEnvironment.IS_REACT_ACT_ENVIRONMENT = previous; });

describe("useReceiving standalone context changes", () => {
  it("invalidates a pending context selection when another tab changes the session", async () => {
    const firstSelection = deferred(); const newSession = deferred();
    const fetchMock = vi.fn().mockResolvedValueOnce(respond({ scope: scopeA }))
      .mockReturnValueOnce(firstSelection.promise).mockReturnValueOnce(newSession.promise);
    vi.stubGlobal("fetch", fetchMock);
    const container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root.render(<Harness selection={scopeA} />));
    await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
    await act(async () => window.dispatchEvent(new Event("terroir:session-changed")));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await act(async () => firstSelection.resolve(respond({ scope: scopeA })));
    expect(container.querySelector("[data-context]")?.textContent).toBe("loading");
    await act(async () => newSession.resolve(new Response(null, { status: 401 })));
    expect(container.querySelector("[data-context]")?.textContent).not.toBe("A");
    expect(container.querySelector("[data-attempt]")?.textContent).toBe("none");
  });
  it("resets an in-flight old-scope operation and permits a successful new-scope lookup without remounting", async () => {
    const oldLookup = deferred(); const newContext = deferred();
    const fetchMock = vi.fn().mockResolvedValueOnce(respond({ scope: scopeA }))
      .mockReturnValueOnce(oldLookup.promise).mockReturnValueOnce(newContext.promise)
      .mockResolvedValueOnce(respond({ scope: scopeB, result: { kind: "exact", confirmable: true, candidate: { ...candidate, wineName: "New wine" } } }));
    vi.stubGlobal("fetch", fetchMock);
    const container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root.render(<Harness selection={scopeA} />));
    await act(async () => container.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(container.querySelector("[data-busy]")?.textContent).toBe("true");
    await act(async () => root.render(<Harness selection={scopeB} />));
    expect(container.querySelector("[data-context]")?.textContent).toBe("loading");
    expect(container.querySelector("[data-busy]")?.textContent).toBe("false");
    expect(container.querySelector("[data-attempt]")?.textContent).toBe("none");
    // Even programmatic submission while the new context loads cannot send old-scope work.
    await act(async () => container.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await act(async () => newContext.resolve(respond({ scope: scopeB })));
    await act(async () => container.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(String(fetchMock.mock.calls[3][0])).toContain("venueId=20000000-0000-0000-0000-000000000002");
    expect(container.querySelector("[data-attempt]")?.textContent).toBe("New wine");
    await act(async () => oldLookup.resolve(respond({ scope: scopeA, result: { kind: "exact", confirmable: true, candidate: { ...candidate, wineName: "Old wine" } } })));
    expect(container.querySelector("[data-context]")?.textContent).toBe("B");
    expect(container.querySelector("[data-attempt]")?.textContent).toBe("New wine");
    expect(container.querySelector("[data-busy]")?.textContent).toBe("false");
  });
  it("soft-checks the selected venue B rather than restoring initial venue A", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(respond({ scope: scopeA })).mockResolvedValueOnce(respond({ scope: scopeB })).mockResolvedValueOnce(respond({ scope: scopeB }));
    vi.stubGlobal("fetch", fetchMock); const container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root.render(<Harness selection={scopeA} />));
    await act(async () => container.querySelector<HTMLButtonElement>("[data-select-b]")!.click()); expect(container.querySelector("[data-context]")?.textContent).toBe("B");
    const dispose = installPilotSessionBridge();
    try {
      await act(async () => { Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" }); document.dispatchEvent(new Event("visibilitychange")); });
      expect(new URL(String(fetchMock.mock.calls.at(-1)![0]), "http://localhost").searchParams.get("venueId")).toBe(scopeB.venueId);
      expect(container.querySelector("[data-context]")?.textContent).toBe("B");
    } finally { dispose(); }
  });
  it("resets busy and workingRef when confirm() returns early at the pre-transport guard", async () => {
    const operationKey = "50000000-0000-4000-8000-000000000001";
    const submission = {
      operationKey, approvalId: candidate.approvalId, packageId: candidate.packageId,
      packageCount: 1, packageVolumeMl: candidate.volumeMl, sourceRef: "INV-1", expectedActorUserId: scopeA.actorUserId,
    };
    const partition = { actorUserId: scopeA.actorUserId, businessId: scopeA.businessId, venueId: scopeA.venueId };
    const snap = readDeliveryDraftSnapshot(partition, () => "60000000-0000-4000-8000-000000000001");
    const typedCandidate = { ...candidate, vintageKind: "unknown" as const };
    const row = confirmDeliveryRow(editDeliveryRow(newDeliveryRow("60000000-0000-4000-8000-000000000002", 1, "Synthetic Wine", "INV-1"), {
      candidate: typedCandidate, operationKey, planned: "1", arrived: "1", accepted: "1", excluded: "0",
    }));
    const preparedRow = { ...row, status: "prepared" as const, submission };
    saveDeliveryDraftAgainst(snap, { ...snap.value, activeRowId: null, rows: [preparedRow] });
    preparePendingReceipt(scopeA, typedCandidate, submission);

    const fetchMock = vi.fn().mockResolvedValue(respond({ scope: scopeA }));
    vi.stubGlobal("fetch", fetchMock);
    let latest!: ReturnType<typeof useReceiving>;
    function ConfirmHarness() {
      const current = useReceiving(scopeA);
      useLayoutEffect(() => { latest = current; });
      return <output data-busy>{String(current.busy)}</output>;
    }
    const container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root.render(<ConfirmHarness />));
    expect(latest.pending).not.toBeNull();

    const setItemSpy = vi.spyOn(localStorage, "setItem");
    const event = { preventDefault() {} } as unknown as React.FormEvent<HTMLFormElement>;
    await act(async () => latest.confirm(event));

    // Confirm exited early before transport, and both busy and workingRef were reset.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(latest.busy).toBe(false);
    expect(container.querySelector("[data-busy]")?.textContent).toBe("false");

    // Re-invoking confirm() is not blocked by a stale workingRef.
    const callsBefore = setItemSpy.mock.calls.length;
    await act(async () => latest.confirm(event));
    expect(setItemSpy.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(latest.busy).toBe(false);
  });
});
