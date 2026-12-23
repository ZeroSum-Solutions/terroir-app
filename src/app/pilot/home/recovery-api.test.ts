import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/domains/personas/workspace-context";
import { collectionStorageKey } from "@/domains/pilot/collection/recovery";
import { preparePendingReceipt } from "../receiving/pending-receipt";
import * as receivingApi from "../receiving/receiving-api";
import { READ_LIMIT_MS } from "@/lib/pilot/read-fetch";
import { loadRecoveryOverview } from "./recovery-api";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const personal: WorkspaceContext = { kind: "personal", tenantId: id(1), tenantName: "Owner", venueId: null, capabilities: { collection: true, count: false, service: false, receive: false, correct: false } };
const collection = { actorUserId: id(2), scope: { tenantId: personal.tenantId, actorId: id(3) }, tenantName: "Owner", bottles: [], identities: [], photos: [], locations: [] };
const discovery = (actor = id(2), tenant = id(1), venueId: string | null = null) => ({ scope: { actorUserId: actor, actorId: id(3), tenantId: tenant, venueId }, title: "Stock", observedAt: "2026-10-13T10:00:00Z", canAssertFacts: false, providerStatus: "not_configured", candidates: [] });
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const run = (context: WorkspaceContext = personal) => loadRecoveryOverview(context, new AbortController().signal);
describe("recovery overview fresh authorization", () => {
  it("reads fresh scoped APIs before exact stores and makes no writes or POST calls", async () => {
    const fetch = vi.fn().mockImplementation((url: string) => Promise.resolve(Response.json(url.startsWith("/api/pilot/collection") ? collection : discovery()))); vi.stubGlobal("fetch", fetch);
    const write = vi.spyOn(Storage.prototype, "setItem"); const remove = vi.spyOn(Storage.prototype, "removeItem");
    const rows = await run(); expect(rows.map(r => r.status)).toEqual(["none", "none"]);
    expect(fetch.mock.calls.every(([url, options]) => url.includes(`tenantId=${personal.tenantId}`) && !options.method && options.cache === "no-store")).toBe(true);
    expect(write).not.toHaveBeenCalled(); expect(remove).not.toHaveBeenCalled(); expect(JSON.stringify(rows)).not.toContain(id(2)); expect(JSON.stringify(rows)).not.toContain(id(3));
  });
  it("does not read browser stores when all fresh requests deny access", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 403 }))); const read = vi.spyOn(Storage.prototype, "getItem");
    expect((await run()).every(r => r.status === "unknown")).toBe(true); expect(read).not.toHaveBeenCalled();
  });
  it("refuses a foreign successful response instead of reading its journal", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => Promise.resolve(Response.json(url.startsWith("/api/pilot/collection") ? { ...collection, scope: { ...collection.scope, tenantId: id(99) } } : discovery(id(2), id(99))))));
    const read = vi.spyOn(Storage.prototype, "getItem"); expect((await run()).every(r => r.status === "unknown")).toBe(true); expect(read).not.toHaveBeenCalled();
  });
  it("collapses inconsistent fresh actor identities to unknown", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => Promise.resolve(Response.json(url.startsWith("/api/pilot/collection") ? collection : discovery(id(99))))));
    expect((await run()).every(r => r.status === "unknown")).toBe(true);
  });
  it("preserves corrupt storage for repair in its original scoped task", async () => {
    const key = collectionStorageKey(collection.actorUserId, collection.scope.tenantId, collection.scope.actorId); localStorage.setItem(key, "PRIVATE malformed payload");
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => Promise.resolve(Response.json(url.startsWith("/api/pilot/collection") ? collection : discovery()))));
    const rows = await run(); expect(rows[0].status).toBe("unknown"); expect(rows[0].href).toContain(`tenantId=${personal.tenantId}`); expect(JSON.stringify(rows)).not.toContain("PRIVATE"); expect(localStorage.getItem(key)).toBe("PRIVATE malformed payload");
  });
  it.each(["missing", "foreign"])("rejects %s stock scope before reading any browser key", async kind => {
    const context: WorkspaceContext = { kind: "business", tenantId: id(1), tenantName: "Business", venueId: id(4), venueName: "Venue", capabilities: { collection: false, count: true, service: true, receive: false, correct: false } };
    const stock = { actorUserId: id(2), scope: kind === "missing" ? undefined : { actorId: id(3), tenantId: id(99), venueId: id(4) }, context: { businessName: "Business", venueName: "Venue" }, bottles: [], lots: [] };
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => Promise.resolve(url.startsWith("/api/pilot/stock") ? Response.json(stock) : new Response(null, { status: 403 }))));
    const read = vi.spyOn(Storage.prototype, "getItem"); expect((await run(context)).every(r => r.status === "unknown")).toBe(true); expect(read).not.toHaveBeenCalled();
  });
  it.each(["actor", "scope"])("rejects a mismatched POS %s before its storage read", async mismatch => {
    const context: WorkspaceContext = { kind: "business", tenantId: id(1), tenantName: "Business", venueId: id(4), venueName: "Venue", capabilities: { collection: false, count: true, service: false, receive: false, correct: false } };
    const scope = { actorId: id(3), tenantId: id(1), venueId: id(4) }; const stock = { actorUserId: id(2), scope, context: { businessName: "Business", venueName: "Venue" }, bottles: [], lots: [] };
    const pos = { actorUserId: mismatch === "actor" ? id(99) : id(2), scope: mismatch === "scope" ? { ...scope, actorId: id(99) } : scope, permission: true, packages: [], observations: [], events: [], links: [] };
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => Promise.resolve(url.startsWith("/api/pilot/stock") ? Response.json(stock) : url.startsWith("/api/pilot/pos") ? Response.json(pos) : new Response(null, { status: 403 }))));
    const read = vi.spyOn(Storage.prototype, "getItem"); const rows = await run(context); expect(rows.find(r => r.label === "Sales records")?.status).toBe("unknown");
    expect(read.mock.calls.some(([key]) => key.startsWith("terroir:pos:") || key.includes(id(99)))).toBe(false);
  });
  it("requires a freshly validated receiving actor before any storage read", async () => {
    const context: WorkspaceContext = { kind: "business", tenantId: id(1), tenantName: "Business", venueId: id(4), venueName: "Venue", capabilities: { collection: false, count: false, service: false, receive: true, correct: true } };
    vi.spyOn(receivingApi, "loadReceivingContext").mockResolvedValue({ kind: "ready", scope: { businessId: id(1), businessName: "Business", venueId: id(4), venueName: "Venue", role: "owner" } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 403 })));
    const read = vi.spyOn(Storage.prototype, "getItem"); const rows = await run(context);
    expect(rows.every(r => r.status === "unknown")).toBe(true); expect(read).not.toHaveBeenCalled();
  });
  it("does not migrate a legacy receipt while reviewing receiving recovery", async () => {
    const context: WorkspaceContext = { kind: "business", tenantId: id(1), tenantName: "Business", venueId: id(4), venueName: "Venue", capabilities: { collection: false, count: false, service: false, receive: true, correct: false } };
    const scope = { actorUserId: id(2), businessId: id(1), businessName: "Business", venueId: id(4), venueName: "Venue", role: "owner" };
    const candidate = { approvalId: id(5), packageId: id(6), producerName: "PRIVATE producer", wineName: "PRIVATE wine", vintageKind: "unknown" as const, vintageYear: null, packageKind: "bottle", volumeMl: 750, countryCode: null, canonicalIdentity: "private" };
    const submission = { operationKey: id(7), approvalId: id(5), packageId: id(6), packageCount: 1, packageVolumeMl: 750, sourceRef: "PRIVATE source", expectedActorUserId: id(2) };
    preparePendingReceipt(scope, candidate, submission, sessionStorage);
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => Promise.resolve(Response.json(url.startsWith("/api/pilot/catalog") ? { scope } : discovery(id(2), id(1), id(4))))));
    const write = vi.spyOn(Storage.prototype, "setItem"); const rows = await run(context);
    expect(rows[0].status).toBe("retained"); expect(localStorage.length).toBe(0); expect(write).not.toHaveBeenCalled(); expect(JSON.stringify(rows)).not.toContain("PRIVATE"); expect(sessionStorage.length).toBe(1);
  });
  it("does not publish summaries after abortion", async () => {
    const controller = new AbortController(); vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => { controller.abort(); return Promise.resolve(Response.json(url.startsWith("/api/pilot/collection") ? collection : discovery())); })); expect(await loadRecoveryOverview(personal, controller.signal)).toEqual([]);
  });
  it("finishes with the sales row unknown when only the sales read never answers", async () => {
    vi.useFakeTimers();
    try {
      const context: WorkspaceContext = { kind: "business", tenantId: id(1), tenantName: "Business", venueId: id(4), venueName: "Venue", capabilities: { collection: false, count: true, service: false, receive: false, correct: false } };
      const stock = { actorUserId: id(2), scope: { actorId: id(3), tenantId: id(1), venueId: id(4) }, context: { businessName: "Business", venueName: "Venue" }, bottles: [], lots: [] };
      const fetch = vi.fn((url: string, _init?: RequestInit) => url.startsWith("/api/pilot/pos") ? new Promise<Response>(() => undefined)
        : Promise.resolve(Response.json(url.startsWith("/api/pilot/stock") ? stock : discovery(id(2), id(1), id(4))))); vi.stubGlobal("fetch", fetch);
      const settled = vi.fn(); void run(context).then(settled);
      await vi.advanceTimersByTimeAsync(READ_LIMIT_MS - 1); expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(settled.mock.calls[0]?.[0].map((r: { label: string; status: string }) => [r.label, r.status])).toEqual([["Count", "none"], ["Sales records", "unknown"], ["Discover", "none"]]);
      expect(fetch.mock.calls.find(([url]) => url.startsWith("/api/pilot/pos"))?.[1]?.signal?.aborted).toBe(true);
    } finally { vi.useRealTimers(); }
  });
});
