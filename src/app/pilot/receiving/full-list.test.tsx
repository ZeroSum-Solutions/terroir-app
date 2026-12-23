import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./receive-access-api", async (original) => ({ ...await original<typeof import("./receive-access-api")>(), loadReceiveAccess: async () => ({ canReceive: true, canCorrect: true }) }));
vi.mock("./cost-api", async (original) => ({ ...await original<typeof import("./cost-api")>(), loadCostPermission: async () => false }));
import { saveDeliveryDraftAgainst, readDeliveryDraftSnapshot } from "@/domains/pilot/receiving/delivery-storage";
import { newDeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { LIST_FULL } from "./receiving-notes";
import { useReceiving } from "./use-receiving";

const scope = { actorUserId: "10000000-0000-4000-8000-000000000001", businessId: "10000000-0000-4000-8000-000000000002", venueId: "10000000-0000-4000-8000-000000000003", businessName: "Business", venueName: "Venue", role: "owner" };
const partition = { actorUserId: scope.actorUserId, businessId: scope.businessId, venueId: scope.venueId };
const candidate = { approvalId: "30000000-0000-4000-8000-000000000001", packageId: "40000000-0000-4000-8000-000000000001", producerName: "Producer", wineName: "Wine", vintageKind: "unknown" as const, vintageYear: null, packageKind: "bottle", volumeMl: 750, countryCode: null, canonicalIdentity: "wine" };
const respond = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const event = { preventDefault() {} } as unknown as React.FormEvent<HTMLFormElement>;
let root: Root | null, latest: ReturnType<typeof useReceiving>;
function Harness() { const receiving = useReceiving(scope); useLayoutEffect(() => { latest = receiving; }); return null; }

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear(); sessionStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async (raw: string) => respond(String(raw).includes("/lookup") ? { scope, result: { kind: "exact", confirmable: true, candidate } } : { scope })));
});
afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.innerHTML = ""; vi.unstubAllGlobals(); });

describe("a delivery list that is full", () => {
  it("says so and leaves the list free to clear when another wine is searched for", async () => {
    const snapshot = readDeliveryDraftSnapshot(partition, () => crypto.randomUUID());
    const rows = Array.from({ length: 100 }, (_, index) => newDeliveryRow(`50000000-0000-4000-8000-${String(index).padStart(12, "0")}`, index + 1, `Wine ${index}`, "Invoice"));
    expect(saveDeliveryDraftAgainst(snapshot, { ...snapshot.value, activeRowId: null, rows })).not.toBeNull();
    const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
    await act(async () => root!.render(<Harness />)); await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    await act(async () => latest.setQuery("Wine")); await act(async () => latest.search(event));
    expect(latest.notice).toBe(LIST_FULL); expect(latest.recoveryBlocked).toBe(false); expect(latest.attempt).toBeNull(); expect(latest.delivery.blocked).toBe(false);
    await act(async () => { expect(latest.delivery.clear()).toBe(true); }); expect(latest.delivery.draft?.rows).toEqual([]);
    await act(async () => latest.search(event)); expect(latest.attempt?.candidate.wineName).toBe("Wine"); expect(latest.recoveryBlocked).toBe(false);
  });
});
