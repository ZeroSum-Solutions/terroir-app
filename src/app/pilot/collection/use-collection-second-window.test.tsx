import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalCollectionRequest, collectionRequestSchema, type CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { advanceCollectionOutcome, beginCollectionOperation, collectionStorageKey, readCollectionJournal } from "@/domains/pilot/collection/recovery";
import { useCollectionOperation } from "./use-collection-operation";

const id = (n: number) => `00000000-0000-0000-0000-${n.toString().padStart(12, "0")}`;
const data: CollectionWorkspace = { actorUserId: id(1), scope: { actorId: id(2), tenantId: id(3) }, tenantName: "Private", bottles: [], locations: [], identities: [], photos: [] };
const request = collectionRequestSchema.parse({ version: 1, actorUserId: data.actorUserId, scope: data.scope, operationKey: id(4), command: { version: 1, kind: "location", name: "Cellar", parentLocationId: null, locationKind: "personal_cellar" } });
const second = collectionRequestSchema.parse({ ...request, operationKey: id(5), command: { ...request.command, name: "Other" } });
const receipt = { version: 1, kind: "collection", action: "location", operationKey: id(4), tenantId: id(3), venueId: null, actorId: id(2), eventId: id(8), locationId: id(9), replayed: false };
const refresh = vi.fn();
function Harness() {
  const op = useCollectionOperation(data, refresh);
  return <><button onClick={() => void op.send(op.journal?.request ?? request)}>Check</button><button onClick={() => op.discardRejected()}>Discard</button><button onClick={() => void op.send(second)}>Second</button><p>{op.journal?.status}|{op.blocked ? "blocked" : "open"}</p></>;
}
const roots: Root[] = [];
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); localStorage.clear(); refresh.mockClear(); });
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; localStorage.clear(); vi.unstubAllGlobals(); });

describe("second window", () => {
  it("takes the answer another window already recorded when the same operation is checked again", async () => {
    const fetchSpy = vi.fn(); vi.stubGlobal("fetch", fetchSpy);
    beginCollectionOperation(localStorage, request, null); advanceCollectionOutcome(localStorage, request, { status: "uncertain" });
    const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root);
    await act(async () => root.render(<Harness />));
    expect(container.textContent).toBe("CheckDiscardSecond" + "uncertain|open");
    // Another window sends it again and it succeeds.
    advanceCollectionOutcome(localStorage, request, { status: "confirmed", receipt });
    await act(async () => container.querySelector("button")!.click());
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(container.textContent).toBe("CheckDiscardSecond" + "confirmed|open");
    expect(readCollectionJournal(localStorage, data)?.canonicalRequest).toBe(canonicalCollectionRequest(request));
    expect(refresh).toHaveBeenCalled();
  });

  async function mount() { const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root); await act(async () => root.render(<Harness />)); return container; }
  const press = (container: HTMLElement, n: number) => act(async () => container.querySelectorAll("button")[n].click());
  const key = collectionStorageKey(data.actorUserId, data.scope.tenantId, data.scope.actorId);

  it("shows the empty journal, and does not lock, when another window discarded the refusal this one is checking", async () => {
    const fetchSpy = vi.fn(); vi.stubGlobal("fetch", fetchSpy);
    beginCollectionOperation(localStorage, request, null); advanceCollectionOutcome(localStorage, request, { status: "uncertain" });
    const container = await mount();
    localStorage.removeItem(key);
    await press(container, 0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(container.textContent).toBe("CheckDiscardSecond" + "|open");
  });

  it("shows a newer finished operation, and does not lock, when this window checks an older one", async () => {
    const fetchSpy = vi.fn(); vi.stubGlobal("fetch", fetchSpy);
    beginCollectionOperation(localStorage, request, null); advanceCollectionOutcome(localStorage, request, { status: "uncertain" });
    const container = await mount();
    localStorage.removeItem(key);
    beginCollectionOperation(localStorage, second, null); advanceCollectionOutcome(localStorage, second, { status: "confirmed", receipt: { ...receipt, operationKey: id(5) } });
    await press(container, 0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(container.textContent).toBe("CheckDiscardSecond" + "confirmed|open");
  });

  it("shows what another window finished before it sends a new operation, then sends it when asked again", async () => {
    const fetchSpy = vi.fn(async () => Response.json({}, { status: 503 })); vi.stubGlobal("fetch", fetchSpy);
    const container = await mount();
    beginCollectionOperation(localStorage, request, null); advanceCollectionOutcome(localStorage, request, { status: "confirmed", receipt });
    await press(container, 2);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(container.textContent).toContain("confirmed|open");
    expect(refresh).toHaveBeenCalled();
    await press(container, 2);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("|open");
  });

  it("never sends a refused operation again once another window dropped it and finished something else", async () => {
    const fetchSpy = vi.fn(); vi.stubGlobal("fetch", fetchSpy);
    beginCollectionOperation(localStorage, request, null); advanceCollectionOutcome(localStorage, request, { status: "rejected" });
    const container = await mount();
    localStorage.removeItem(key);
    beginCollectionOperation(localStorage, second, null); advanceCollectionOutcome(localStorage, second, { status: "confirmed", receipt: { ...receipt, operationKey: id(5) } });
    await press(container, 0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(readCollectionJournal(localStorage, data)?.request.operationKey).toBe(id(5));
    expect(container.textContent).toContain("confirmed|open");
  });

  it("does not lock when the refusal being discarded was already discarded in another window", async () => {
    beginCollectionOperation(localStorage, request, null); advanceCollectionOutcome(localStorage, request, { status: "rejected" });
    const container = await mount();
    localStorage.removeItem(key);
    await press(container, 1);
    expect(container.textContent).toBe("CheckDiscardSecond" + "|open");
  });
});
